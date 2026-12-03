import { AnnotationMode, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import { createOcrRegion } from './ocrRegionModel';
import { runOcrRegion } from './ocrRegionRunner';
import { containsRasterImage, rasterizePdfPageForOcr, rasterizedPdfPageToOcrEnginePageInput, type PdfRasterizerDocumentLike } from './pdfPageRasterizer';
import { convertTextContentToOcrPageResult } from './ocrPdfSourceBridge';
import { extractScaleOneViewportTransform } from './ocrViewportGeometry';
import { mergeMixedOcrPage } from './ocrMixedPageResult';
import { guidedCropBounds, isContainedNativeItem, nativeTextInTableCell, scopedOcrWords } from './guidedRegionGeometry';
import { preprocessOcrImageData } from './preprocessing/ocrImagePreprocessor';
import { readVerifiedTable, type VerifiedTableDraft } from './verified-table/verifiedTableClient';
import type { OcrAffineTransform, OcrWord } from './types';

export type GuidedRegionOcrResult = { sourceImage:Uint8Array; nativeWords:OcrWord[]; width:number; height:number; pixelToPdf?:OcrAffineTransform } & ({
  kind:'text'; words:OcrWord[]; mode:'native'|'ocr'|'mixed'; incomplete:boolean;
} | {
  kind:'table'; table:VerifiedTableDraft|null; nativeByCell:ReadonlyMap<string,string>;
});

async function enhanceCrop(bytes:Uint8Array, signal:AbortSignal) {
  const bitmap=await createImageBitmap(new Blob([bytes.slice().buffer],{type:'image/png'}));
  try {
    signal.throwIfAborted();
    const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);
    const context=canvas.getContext('2d');
    if (!context) throw new Error('Cannot enhance this OCR crop.');
    context.drawImage(bitmap,0,0);
    const pixels=context.getImageData(0,0,bitmap.width,bitmap.height);
    context.putImageData(preprocessOcrImageData(pixels,{mode:'sauvola',sauvolaWindowRadius:35,contrastLowPercentile:0.002}),0,0);
    return new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer());
  } finally { bitmap.close(); }
}

/** Read only. The result is never attached to the OCR, annotation or Writer stores. */
export async function reviewGuidedOcrRegion(input:{
  document:PDFDocumentProxy; page:PDFPageProxy; region:SourceRegion; owner:DocumentMutationOwner; signal:AbortSignal;
}):Promise<GuidedRegionOcrResult> {
  const {document,page,region,owner}=input;
  const signal=AbortSignal.any([input.signal,AbortSignal.timeout(90_000)]);
  const check=()=>{
    signal.throwIfAborted();
    if (!isDocumentMutationOwnerCurrent(owner)||page.pageNumber!==region.pageNumber) throw new Error('The source PDF changed before OCR could complete.');
  };
  check();
  const viewport=page.getViewport({scale:1});
  const bbox=guidedCropBounds(viewport,region.rect);
  const pageIndex=region.pageNumber-1;
  const profile=region.ocrProfile??'clean-text';
  const [text,operators]=await Promise.all([
    raceWithAbort(page.getTextContent({disableNormalization:true}),signal,'read native source crop text'),
    raceWithAbort(page.getOperatorList({annotationMode:AnnotationMode.DISABLE}),signal,'inspect source crop page'),
  ]);
  check();
  const native=convertTextContentToOcrPageResult({
    pageIndex,width:viewport.width,height:viewport.height,viewportTransform:extractScaleOneViewportTransform(viewport),
    items:text.items.flatMap(item=>'str'in item&&isContainedNativeItem(item,bbox)?[item]:[]),
  });
  const nativeWords=scopedOcrWords(native,bbox).words??[];
  // PDF.js and the OCR rasterizer use the same viewport/Canvas runtime; the OCR interface also accepts test and worker surfaces.
  const rasterizerDocument=document as unknown as PdfRasterizerDocumentLike;
  const ras=await rasterizePdfPageForOcr({document:rasterizerDocument,pageIndex,region:bbox,scale:profile==='low-contrast'?5:4.1667,
    mimeType:'image/png',preprocessing:{mode:'none'},signal,maxCanvasPixels:profile==='low-contrast'?4_000_000:8_000_000,suppressAnnotations:true});
  check();
  if (!ras.imageBytes.length) throw new Error('The selected crop could not be rendered.');
  const sourceImage=ras.imageBytes;
  const pageInput=rasterizedPdfPageToOcrEnginePageInput(ras);
  const common={sourceImage,nativeWords,width:ras.rasterWidth,height:ras.rasterHeight,pixelToPdf:pageInput.pixelToPdfTransform};
  if (profile==='ruled-table') {
    const table=await readVerifiedTable(pageInput,signal);
    check();
    const nativeByCell=new Map<string,string>();
    if(table&&pageInput.pixelToPdfTransform&&pageInput.rasterWidth===table.width&&pageInput.rasterHeight===table.height) {
      for(const cell of table.rows.flat()) {
        const text=nativeTextInTableCell(nativeWords,cell.sourceRect,pageInput.pixelToPdfTransform);
        if(text)nativeByCell.set(cell.id,text);
      }
    }
    return {...common,kind:'table',table,nativeByCell};
  }
  if(nativeWords.length&&!containsRasterImage(operators.fnArray)&&profile==='clean-text') {
    return {...common,kind:'text',mode:'native',words:nativeWords,incomplete:false};
  }
  if(profile==='low-contrast') pageInput.imageBytes=await enhanceCrop(sourceImage,signal);
  check();
  const documentFingerprint=owner.session.documentKey??region.id;
  const ocrRegion=createOcrRegion({id:region.id,documentFingerprint,pageIndex,bbox,mode:'text',geometryProvenance:'pdf-user-space-v2'});
  try{
    const result=await runOcrRegion({documentFingerprint,region:ocrRegion,page:pageInput,
      profileId:profile==='low-contrast'?'low-quality-scan':'region-only',signal});
    check();
    if(result.pageResult.geometryProvenance!=='pdf-user-space-v2') throw new Error('OCR could not locate its output inside the original crop.');
    const scan=scopedOcrWords(result.pageResult,bbox);
    const merged=nativeWords.length?mergeMixedOcrPage({...native,words:nativeWords,lines:[],blocks:[]},scan):scan;
    return {...common,kind:'text',mode:nativeWords.length?'mixed':'ocr',words:merged.words??[],incomplete:merged.status==='partial'};
  } catch(error) {
    check();
    if(!nativeWords.length)throw error;
    return {...common,kind:'text',mode:'mixed',words:nativeWords,incomplete:true};
  }
}
