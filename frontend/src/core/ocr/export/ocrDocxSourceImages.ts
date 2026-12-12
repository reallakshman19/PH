import {acquireCaptionedMixedFigure} from '../layout/acquireCaptionedMixedFigure';
import {planCaptionedMixedPage} from '../layout/captionedMixedPage';
import {invertAffineMatrix} from '../../cad-geometry/matrix';
import {rasterFigureLabelOwners} from '../layout/rasterRegionModel';
import { imageOwnedTextForLayout } from '../layout/imageRegionOwnership';
import { associateDocxFigureCaptions } from './ocrDocxFigureCaptions';
import { resolveOcrSourcePageIndex } from '../ocrPageSourceIndex';
import type { OcrDocumentResult,OcrAnyBlock } from '../types';
import type { PageGraph } from '../../pages/types';
import type { WriterElementV2 } from '../../writer-v2/types';
import type { WriterAssetRecordV2 } from '../../writer-v2/persistence/indexedDbWriterStore';
import { computeFileHash } from '../../document/fileHash';
import { loadPdfDocumentForOcrRasterizer,rasterizePdfPageForOcr } from '../pdfPageRasterizer';
import { computeMarkdownZipCropScale,isPngByteHeader } from './ocrMarkdownZipExport';
import { sortOcrBlocksInReadingOrder } from '../layout/readingOrderSorter';
import { projectRectWithAffineTransform } from '../ocrViewportGeometry';
import { throwIfAborted } from '../../cancellation/operationCancellation';
import {projectScanAnalysisPage} from '../preprocessing/scanAnalysisGeometry';

export interface OcrDocxSourceOptions {
 pdfBytes?:Uint8Array|null;
 sourceFingerprintMismatch?:boolean;
 pageGraph?:PageGraph|null;
 signal?:AbortSignal;
 /** Optional source sheet dimensions; editable content can still reflow. */
 preserveSourcePageGeometry?:boolean;
 /** Opt-in continuous editable tables; physical source records stay unchanged. */
 reflowContinuedTables?:boolean;
 continuationCaptionsOutsideTable?:boolean;
 /** User-selected local receipt; no source strings or image data. */
 downloadReceipt?:boolean;
 /** Identifies the real entry point in an optional local receipt. */
 entryPoint?:'file-convert'|'ocr-download';
 /** Explicit layout-mode choice; default leaves OCR editable. */
 deduplicateImageText?:boolean;
}
function pngDataUrl(bytes:Uint8Array){
 let binary='';
 for(let offset=0;offset<bytes.length;offset+=8192)binary+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
 return 'data:image/png;base64,'+btoa(binary);
}

/** Export-only visual projection of measured PDF image placements. The OCR
 * result stores geometry, not another binary asset database. Reuse the existing
 * region rasterizer and Writer asset resolver. Crops are rendered appearance,
 * not an assertion of original image-XObject bytes or semantic figure count. */
export async function collectOcrDocxSourceImages(result:OcrDocumentResult,options:OcrDocxSourceOptions={}){
 const assets=new Map<string,WriterAssetRecordV2>(),images:WriterElementV2[]=[],warnings:string[]=[];
 const pages=result.pages.slice();
 const captionPairs=new Map<string,string>();
 const hasRegions=pages.some(page=>page.sourceImageRegions?.length);
 if(!hasRegions)return {result,images,assets:[...assets.values()],warnings,captionPairs};
 if(!options.pdfBytes||options.sourceFingerprintMismatch){
  warnings.push('Source image crops unavailable: the matching original PDF is not loaded. Editable text and tables retained.');
  return {result,images,assets:[...assets.values()],warnings,captionPairs};
 }
 let document:Awaited<ReturnType<typeof loadPdfDocumentForOcrRasterizer>>|undefined;
 try{
  document=await loadPdfDocumentForOcrRasterizer(options.pdfBytes);
  for(const [index,page] of pages.entries()){
   const regions=page.sourceImageRegions??[];
   if(!regions.length)continue;
   throwIfAborted(options.signal,'export source image crops');
   const pageIndex=resolveOcrSourcePageIndex(page,index);
   // The existing graph is authoritative. Do not crop a stale page index
   // after a source reorder; text export remains available with a warning.
   if(page.pageId&&options.pageGraph&&options.pageGraph.pages.find(p=>p.pageId===page.pageId)?.currentIndex!==pageIndex){
    warnings.push('Page '+(pageIndex+1)+': image placement no longer matches the current source page. Re-run OCR to refresh the crop.');
    continue;
   }
   if(page.geometryProvenance!=='pdf-user-space-v2'){
    warnings.push('Page '+(pageIndex+1)+': image coordinates lack source PDF provenance.');continue;
   }
   const transform=page.viewportTransform,inverse=transform?invertAffineMatrix([...transform]):undefined;
   const candidate=transform&&inverse?planCaptionedMixedPage(page,r=>projectRectWithAffineTransform(r,transform),r=>projectRectWithAffineTransform(r,inverse)):undefined;
   let plan:Awaited<ReturnType<typeof acquireCaptionedMixedFigure>>;
   if(candidate){
    try{
     const background=await rasterizePdfPageForOcr({document,pageIndex,region:candidate.backgroundRect,scale:computeMarkdownZipCropScale(candidate.backgroundRect),
       mimeType:'image/png',suppressAnnotations:true,signal:options.signal});
     plan=await acquireCaptionedMixedFigure(page,candidate,background,options.signal);
    }catch(cause){throwIfAborted(options.signal,'measure mixed source figure');warnings.push('Page '+(pageIndex+1)+': mixed figure paint measurement incomplete: '+String(cause));}
    if(!plan)warnings.push('Page '+(pageIndex+1)+': background paint could not be reconciled; retaining original source image placements.');
   }
   let bandUsed=false;
   const requested=plan?[plan.rect,...regions]:regions;
   const markers:OcrAnyBlock[]=[],byMarker=new Map<string,WriterElementV2>(),successfulOrdinals=new Set<number>();
   for(const [requestedIndex,rect] of requested.entries()){
    const band=!!plan&&requestedIndex===0;
    const ordinal=plan?Math.max(0,requestedIndex-1):requestedIndex;
    throwIfAborted(options.signal,'export source image placement');
    try{
     if(![rect.x,rect.y,rect.width,rect.height].every(Number.isFinite)||rect.width<=0||rect.height<=0)throw new Error('invalid image footprint');
     const crop=await rasterizePdfPageForOcr({document,pageIndex,region:rect,scale:computeMarkdownZipCropScale(rect),
       mimeType:'image/png',suppressAnnotations:true,signal:options.signal});
     if(!isPngByteHeader(crop.imageBytes))throw new Error('source crop is not a PNG');
     const digest=await computeFileHash(crop.imageBytes),assetId='ocr-docx-crop-'+digest;
     if(!assets.has(assetId))assets.set(assetId,{id:assetId,documentFingerprint:result.documentFingerprint,kind:'image',mimeType:'image/png',
       dataUrl:pngDataUrl(crop.imageBytes),width:crop.rasterWidth,height:crop.rasterHeight,createdAt:result.createdAt,updatedAt:result.createdAt});
     const id='source-image-'+(page.pageId??pageIndex)+':'+ordinal;
     const display=page.viewportTransform?projectRectWithAffineTransform(rect,page.viewportTransform):rect;
     markers.push({id,type:'figure',rect,bbox:rect,source:page.pageType==='scanned'?'ocr-raster-figure':'native-image-placement',...(page.scanAnalysisImageRegions?.[ordinal]?{scanAnalysisBox:{...page.scanAnalysisImageRegions[ordinal]}}:{})});
     successfulOrdinals.add(ordinal);
     byMarker.set(id,{id,documentFingerprint:result.documentFingerprint,pageIndex,...(page.pageId?{pageId:page.pageId}:{}),
       type:'imageBox',imageAssetId:assetId,rect:{...rect,width:display.width,height:display.height},
       plainText:band?'Source figure (rendered band)':'Source image placement '+(ordinal+1),style:{zIndex:0},createdAt:result.createdAt,updatedAt:result.createdAt,locked:false,hidden:false});
     if(band){bandUsed=true;break;}
    }catch(cause){throwIfAborted(options.signal,'export source image placement');warnings.push('Page '+(pageIndex+1)+', image '+(ordinal+1)+': '+String(cause));}
   }
   if(markers.length){
    const original=[...page.blocks,...markers];
    const layout=projectScanAnalysisPage({...page,blocks:original});
    const ordered=sortOcrBlocksInReadingOrder(layout.blocks,{viewportTransform:layout.viewportTransform,geometryProvenance:layout.geometryProvenance});
    const captions=associateDocxFigureCaptions(layout,ordered,new Set(byMarker.keys()));
    // Use corrected ordering while returning original physical rectangles.
    const physical=new Map(original.map(b=>[b.id,b]));
    const blocks=ordered.map(b=>physical.get(b.id)??b);
    // Keep the actual styled caption and its source identities.
    const consumed=new Set<string>();
    const imageOwned=bandUsed&&plan?plan.ownedBlockIds:page.pageType==='scanned'?rasterFigureLabelOwners(page,successfulOrdinals):options.preserveSourcePageGeometry&&options.deduplicateImageText?imageOwnedTextForLayout(page,successfulOrdinals):new Set<string>();
    if(imageOwned.size)warnings.push('Page '+(pageIndex+1)+': '+imageOwned.size+' image-owned OCR text block(s) represented once by the source image in this export. Original editable OCR evidence remains available in OCR review.');
    const captionIds=new Set([...captions.values()].map(c=>c.id));
    for(const id of imageOwned)if(!captionIds.has(id))consumed.add(id);
    const retained=blocks.filter(block=>!consumed.has(block.id));
    if(bandUsed&&plan)warnings.push('Page '+(pageIndex+1)+': page-sized raster and contained image paints reconstructed as one captioned source figure; figure labels remain in source review. Residual unowned raster pixels outside the figure: '+plan.residualInkPixels+'.');
    pages[index]={...page,...(bandUsed&&plan?{sourceImageRegions:[plan.rect]}:{}),blocks:retained,structureReadingOrder:true};
    for(const [order,block] of retained.entries()){
     const image=byMarker.get(block.id),caption=captions.get(block.id);
     if(image){images.push({...image,docxOrder:order});if(caption?.text)captionPairs.set(image.id,caption.id);}
    }
   }
  }
 }catch(cause){
  throwIfAborted(options.signal,'export source image crops');warnings.push('Source image extraction incomplete: '+String(cause));
 }finally{await document?.destroy?.().catch(()=>undefined);}
 if(images.length)warnings.push('Included '+images.length+' rendered source image placement(s). OCR text remains editable; graphical crops may include nearby overlaid text. Original PDF image objects are not reconstructed; only unambiguous, explicitly classified captions receive a keep-with-figure relationship.');
 return {result:{...result,pages},images,assets:[...assets.values()],warnings,captionPairs};
}
