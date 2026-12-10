import { readNativeDocumentTables } from '@/core/document-source/nativeDocumentTables';
import { nativeTableFromScene, ruledTableFromGeometry } from './nativeTableFromGeometry';
import { readNativeSourceScene } from '@/core/document-source/nativeSourceScene';
import { classifyNativeTextPaint } from '@/core/document-source/nativeTextVisibility';
import type { SourceScene } from '@/core/cad-geometry/sourceScene';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { readNativePageOperators } from '@/core/document-source/nativePageOperators';
import { readNativePageTextContent } from '@/core/document-source/nativePageTextContent';
import { createOcrRegion } from './ocrRegionModel';
import { planOcrArea, planRuledTableArea } from './ocrAreaProcessing';
import { useOcrStore } from './ocrStore';
import type { OcrExecutionPolicy } from './ocrExecutionPolicy';
import type { OcrProfileId } from './ocrProfiles';
import { getOcrProcessingPolicy } from './ocrProcessingPreferences';
import { runOcrRegion } from './ocrRegionRunner';
import { containsRasterImage, rasterizePdfPageForOcr, rasterizedPdfPageToOcrEnginePageInput, type PdfRasterizerDocumentLike } from './pdfPageRasterizer';
import { convertTextContentToOcrPageResult } from './ocrPdfSourceBridge';
import { extractScaleOneViewportTransform, projectRectWithAffineTransform } from './ocrViewportGeometry';
import { mergeMixedOcrPage } from './ocrMixedPageResult';
import { guidedCropBounds, isContainedNativeItem, nativeTextInTableCell, scopedOcrWords } from './guidedRegionGeometry';
import type { OcrPreprocessingMode } from './preprocessing/ocrImagePreprocessor';
import { readVerifiedTable, type VerifiedTableDraft } from './verified-table/verifiedTableClient';
import { readStraightTableRules } from './tables/ocrStraightRuleClient';
import type { OcrAffineTransform, OcrWord, PdfRect, OcrTableBlock } from './types';

export type GuidedRegionOcrSettings = { policy:OcrExecutionPolicy; profileId:OcrProfileId; engineId:string; forceOcr?:boolean };

export function getGuidedRegionOcrSettings():GuidedRegionOcrSettings {
  const {profileId,engineId,forceOcr}=useOcrStore.getState();
  return {policy:getOcrProcessingPolicy(),profileId,engineId,forceOcr};
}

type GuidedRegionProcessing = {
  content:'text'|'table'|'equation'; cleanup:OcrPreprocessingMode; recognizerId:string;
  width:number; height:number; cellCleanup?:OcrPreprocessingMode;
};

export type GuidedRegionOcrResult = { sourceImage:Uint8Array; nativeWords:OcrWord[]; width:number; height:number; pixelToPdf?:OcrAffineTransform;
  processing?:GuidedRegionProcessing; warnings?:string[] } & ({
  kind:'text'; words:OcrWord[]; mode:'native'|'ocr'|'mixed'; incomplete:boolean;
} | {
  kind:'table'; table:VerifiedTableDraft|null; nativeByCell:ReadonlyMap<string,string>;
  fallbackWords?:OcrWord[]; fallbackText?:string; viewportTransform?:OcrAffineTransform;
  nativeTable?:OcrTableBlock;
  nativeTableDirect?:boolean;
  nativeTables?:OcrTableBlock[];
  recoveredTable?:OcrTableBlock;
});

/** Adapt a saved source selection to the same PDF-space intent as working OCR. */
export function guidedRegionIntent(region:SourceRegion, bbox:PdfRect, documentFingerprint:string) {
  return createOcrRegion({
    id:region.id,documentFingerprint,pageIndex:region.pageNumber-1,bbox,geometryProvenance:'pdf-user-space-v2',
    mode:region.ocrProfile==='ruled-table'?'table':region.ocrProfile==='equation'?'review':'text',
    exportMark:region.ocrProfile==='equation'?'equation':undefined,
    imageCleanup:region.imageCleanup??(region.ocrProfile==='low-contrast'?'faint':undefined),
  });
}

/** Read only. The result is never attached to the OCR, annotation or Writer stores. */
export async function reviewGuidedOcrRegion(input:{
  document:PDFDocumentProxy; page:PDFPageProxy; region:SourceRegion; owner:DocumentMutationOwner; signal:AbortSignal;
  comparePaddle?:boolean;
  settings?:GuidedRegionOcrSettings;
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
  const documentFingerprint=owner.session.documentKey??region.id;
  const ocrRegion=guidedRegionIntent(region,bbox,documentFingerprint);
  const {profileId:pageProfileId,engineId,policy,forceOcr}=input.settings??getGuidedRegionOcrSettings();
  const forceRaster=ocrRegion.imageCleanup==='page-settings'&&(forceOcr===true||pageProfileId==='force-ocr');
  const tablePlan=profile==='ruled-table'?planRuledTableArea(ocrRegion,policy,pageProfileId):null;
  const plan=tablePlan??planOcrArea(ocrRegion,policy,pageProfileId);
  const content=profile==='equation'?'equation':profile==='ruled-table'?'table':'text';
  const warnings:string[]=[];
  const readAvailable=async <T,>(label:string,read:()=>Promise<T>):Promise<T|undefined>=>{
    try{return await read();}catch(cause){check();warnings.push(label+': '+String(cause));return undefined;}
  };
  const [textContent,operators]=forceRaster?[undefined,undefined] as const:await Promise.all([
    readAvailable('Native text unavailable',()=>readNativePageTextContent(page,'raw',()=>page.getTextContent({disableNormalization:true}),signal,'read native region text')),
    readAvailable('Native operator inspection unavailable',()=>readNativePageOperators(page,'no-annotations',signal)),
  ]);
  check();
  const native=textContent?await readAvailable('Native text conversion incomplete',async()=>convertTextContentToOcrPageResult({
    pageIndex,width:viewport.width,height:viewport.height,viewportTransform:extractScaleOneViewportTransform(viewport),
    items:textContent.items.flatMap(item=>'str'in item&&isContainedNativeItem(item,bbox)?[item]:[]),
  })):undefined;
  const nativeWords=native?scopedOcrWords(native,bbox).words??[]:[];
  // One scene for this recognition operation, including native/OCR fallback
  // candidates. The worker and paint parser are shared with CAD; never
  // reinterpret the PDF separately for every table text candidate.
  let sceneJob:Promise<SourceScene>|undefined;
  const nativeTableFor=async(words:readonly OcrWord[],transform:OcrAffineTransform,preferNative=false)=>{
    if(!operators||!words.length)return undefined;
    sceneJob??=readNativeSourceScene(page,projectRectWithAffineTransform(bbox,transform),undefined,signal,
      {page,policy:'no-annotations',operators});
    const scene=await sceneJob;
    check();
    return nativeTableFromScene({scene,transform,words,pageIndex,preferNative});
  };
  const nativeOnly=nativeWords.length>0&&operators&&!containsRasterImage(operators.fnArray)&&profile==='clean-text'
    &&(region.imageCleanup===undefined||region.imageCleanup==='none');
  const cleanup=nativeOnly?'none':plan.raster.preprocessing.mode??'none';

  // PDF.js and the OCR rasterizer share the browser viewport and canvas runtime.
  const rasterizerDocument=document as unknown as PdfRasterizerDocumentLike;
  const ras=await readAvailable('Raster unavailable',()=>rasterizePdfPageForOcr({document:rasterizerDocument,pageIndex,region:bbox,...plan.raster,
    ...(nativeOnly?{preprocessing:{mode:'none' as const}}:{}),includeOriginal:cleanup!=='none',
    mimeType:'image/png',signal,suppressAnnotations:true,forceOcr:forceRaster}));
  check();
  if(!ras?.imageBytes.length){
    if(!nativeWords.length)throw new Error('The selected crop could not be rendered. '+warnings.join(' '));
    const common={sourceImage:new Uint8Array(),nativeWords,width:region.rect.width,height:region.rect.height,warnings:[...warnings,'Native text retained; raster reading and preview unavailable.']};
    if(tablePlan){
      const transform=extractScaleOneViewportTransform(viewport);
      const nativeTable=operators&&transform?await readAvailable('Native table geometry unavailable',()=>nativeTableFor(nativeWords,transform)):undefined;
      return {...common,kind:'table',table:null,nativeByCell:new Map(),fallbackWords:nativeWords,nativeTable,viewportTransform:transform};
    }
    return {...common,kind:'text',mode:'native',words:nativeWords,incomplete:true};
  }
  const sourceImage=ras.originalImageBytes??ras.imageBytes;
  const pageInput=rasterizedPdfPageToOcrEnginePageInput(ras);
  const common={sourceImage,nativeWords,width:ras.rasterWidth,height:ras.rasterHeight,pixelToPdf:pageInput.pixelToPdfTransform,warnings};
  const receipt=(recognizerId:string,cleanup:OcrPreprocessingMode,cellCleanup?:OcrPreprocessingMode):GuidedRegionProcessing=>({
    recognizerId,cleanup,content,width:ras.rasterWidth,height:ras.rasterHeight,
    ...(cellCleanup ? {cellCleanup} : {}),
  });
  if (tablePlan) {
    // Preserve explicit image cleanup/comparison and force-OCR choices. A
    // complete, visible native grid needs no OCR recognition; the crop above
    // is only its source preview. Mixed/ambiguous sources retain existing OCR.
    const transform=extractScaleOneViewportTransform(viewport);
    const hasPageRaster=operators?containsRasterImage(operators.fnArray):true;
    if(operators&&transform&&!hasPageRaster&&!forceRaster&&!input.comparePaddle&&!tablePlan.cellPreprocessing
      &&(region.imageCleanup===undefined||region.imageCleanup==='none')&&classifyNativeTextPaint(operators)!=='unsupported'
      &&nativeWords.length&&nativeWords.every(word=>!/[\uFFFD\uE000-\uF8FF]/u.test(word.text))){
      const tables=await readAvailable('Native table reading incomplete',()=>readNativeDocumentTables(page,bbox,signal,document));
      if(tables?.some(t=>t.verificationStatus==='draft'))warnings.push('Native text has source clipping; verify readings against the crop or compare with OCR.');
      if(tables?.length)return {...common,kind:'table',table:null,nativeByCell:new Map(),fallbackWords:nativeWords,
        nativeTable:tables[0],nativeTables:tables,nativeTableDirect:true,viewportTransform:transform,processing:receipt('native-table','none')};
    }
    // Existing curved/ruled OCR and ordinary region fallback remain intact.
    let table:VerifiedTableDraft|null=null;
    try { table=await readVerifiedTable(pageInput,signal,{
      comparePaddle:input.comparePaddle,
      cellPreprocessing:tablePlan.cellPreprocessing,
      languageHints:tablePlan.recognition.languageHints,
    }); } catch(cause) { check(); warnings.push('Ruled-table recognition unavailable: '+String(cause)); }
    check();
    const nativeByCell=new Map<string,string>();
    if(table&&pageInput.pixelToPdfTransform&&pageInput.rasterWidth===table.width&&pageInput.rasterHeight===table.height) {
      for(const cell of table.rows.flat()) {
        const text=nativeTextInTableCell(nativeWords,cell.sourceRect,pageInput.pixelToPdfTransform);
        if(text)nativeByCell.set(cell.id,text);
      }
    }
    let fallbackWords:OcrWord[]|undefined,fallbackText:string|undefined;
    let nativeTable:OcrTableBlock|undefined,recoveredTable:OcrTableBlock|undefined;
    let rules:Awaited<ReturnType<typeof readStraightTableRules>>=null;
    let fallbackEngine=nativeWords.length?'native-pdf':engineId;
    if(!table){
      fallbackWords=nativeWords;
      // Avoid OCR only when complete native text and physical rules already
      // explain a purely digital page. Mixed pages receive region OCR first.
      if(operators&&transform&&!hasPageRaster){
        try { nativeTable=await nativeTableFor(nativeWords,transform); }
        catch { /* Ordinary OCR remains available. */ }
      }
      // Use the same ordinary region OCR engine/profile. A strongly
      // evidenced straight grid can remove printed rules from a disposable
      // recognition raster, while display and coordinates use the original.
      if(!nativeTable){
        if(transform){
          try { rules=await readStraightTableRules(sourceImage,projectRectWithAffineTransform(bbox,transform),signal); }
          catch(cause) { check(); warnings.push('Printed table rules unavailable: '+String(cause)); }
        }
        try {
          const scanInput=rules?.cleanedImage?{...pageInput,imageBytes:rules.cleanedImage}:pageInput;
          const run=await runOcrRegion({documentFingerprint,region:ocrRegion,page:scanInput,
            engineId,profileId:plan.profileId,recognition:plan.recognition,signal});
          check();
          fallbackEngine=run.documentResult.engineId;
          if(run.pageResult.geometryProvenance==='pdf-user-space-v2'){
            const scan=scopedOcrWords(run.pageResult,bbox);
            const merged=native&&nativeWords.length?mergeMixedOcrPage({...native,words:nativeWords,lines:[],blocks:[]},scan):scan;
            fallbackWords=merged.words??[];
            fallbackText=run.regionResult.text;
          }
        } catch(cause) { check(); warnings.push('Table OCR fallback incomplete: '+String(cause)); }
      }
    }
    if(!table&&!nativeTable&&transform){
      if(operators){
        try { nativeTable=await nativeTableFor(fallbackWords??nativeWords,transform); }
        catch(cause) { check(); warnings.push('Native table geometry unavailable: '+String(cause)); }
      }
      if(!nativeTable&&rules&&fallbackWords?.length){
        try {
          recoveredTable=ruledTableFromGeometry({region:projectRectWithAffineTransform(bbox,transform),transform,
            words:fallbackWords,pageIndex,lines:rules.lines,tolerance:rules.tolerance,source:'ocr-straight-rules'});
        } catch(cause) { check(); warnings.push('Printed table grid recovery incomplete: '+String(cause)); }
      }
    }
    return {...common,kind:'table',table,nativeByCell,fallbackWords,fallbackText,nativeTable,recoveredTable,
      viewportTransform:transform,
      processing:receipt(table?'verified-table':nativeTable?'native-table':recoveredTable?'ocr-straight-rules':fallbackEngine,
        'none',table?tablePlan.cellPreprocessing?.mode:undefined)};
  }
  if(nativeOnly) {
    return {...common,kind:'text',mode:'native',words:nativeWords,incomplete:false,
      processing:receipt('native-pdf','none')};
  }
  try{
    const result=await runOcrRegion({documentFingerprint,region:ocrRegion,page:pageInput,
      engineId,profileId:plan.profileId,recognition:plan.recognition,signal});
    check();
    if(result.pageResult.geometryProvenance!=='pdf-user-space-v2') throw new Error('OCR could not locate its output inside the original crop.');
    const scan=scopedOcrWords(result.pageResult,bbox);
    const merged=native&&nativeWords.length?mergeMixedOcrPage({...native,words:nativeWords,lines:[],blocks:[]},scan):scan;
    return {...common,kind:'text',mode:nativeWords.length?'mixed':'ocr',words:merged.words??[],incomplete:merged.status==='partial'||warnings.length>0,
      processing:receipt(result.documentResult.engineId,cleanup)};
  } catch(error) {
    check();
    if(!nativeWords.length)throw error;
    warnings.push('Raster recognition incomplete: '+String(error));
    return {...common,kind:'text',mode:'mixed',words:nativeWords,incomplete:true,
      processing:receipt('native-pdf','none')};
  }
}
