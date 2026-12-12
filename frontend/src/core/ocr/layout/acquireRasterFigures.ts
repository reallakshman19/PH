import type {OcrEnginePageInput} from '../engines/ocrEngineContract';
import type {OcrPageResult,PdfRect} from '../types';
import {invertAffineMatrix} from '../../cad-geometry/matrix';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import {throwIfAborted} from '../../cancellation/operationCancellation';
import {MAX_STRAIGHT_RULE_PIXELS} from '../tables/ocrStraightRuleGeometry';
import {explicitFigureCaption,findRasterFigureEvidence} from './rasterFigureEvidence';
import {projectScanAnalysisPage} from '../preprocessing/scanAnalysisGeometry';
import {cloneScanBoundaryCorrection,createScanSourceGeometry} from '../preprocessing/scanSourceGeometry';

/** Acquire graphic evidence on the same raster/coordinate plane as OCR.
 * Publish immutable physical-source crop bounds and optional rectified
 * layout bounds together. The original PDF remains the crop authority. */
export async function acquireRasterFigures(page:OcrPageResult,source:OcrEnginePageInput,signal?:AbortSignal):Promise<OcrPageResult>{
 if(page.pageType!=='scanned'||page.geometryProvenance!=='pdf-user-space-v2'||source.region||page.sourceImageRegions?.length||!source.pixelToPdfTransform||!source.imageBytes.length||typeof createImageBitmap==='undefined'||typeof OffscreenCanvas==='undefined')return page;
 const correction=cloneScanBoundaryCorrection(page.scanBoundaryCorrection);
 const analysis=correction?projectScanAnalysisPage(page):page;
 if(source.scanBoundaryCorrection&&(!correction||analysis===page))return page;
 const anchors=analysis.blocks.filter(b=>b.type==='paragraph'&&explicitFigureCaption(b.text??'')&&b.lineIds?.length&&b.lineIds.length<=3&&b.wordIds?.length);
 if(!anchors.length)return page;
 const transform=source.pixelToPdfTransform,inverse=invertAffineMatrix([...transform]);
 if(!inverse)return page;
 let bitmap:ImageBitmap|undefined,canvas:OffscreenCanvas|undefined;
 try{
  throwIfAborted(signal,'inspect source figure regions');
  bitmap=await createImageBitmap(new Blob([new Uint8Array(source.imageBytes)]));
  if(bitmap.width!==source.rasterWidth||bitmap.height!==source.rasterHeight)return page;
  const scale=Math.min(1,Math.sqrt(MAX_STRAIGHT_RULE_PIXELS/(bitmap.width*bitmap.height)));
  const width=Math.max(1,Math.floor(bitmap.width*scale)),height=Math.max(1,Math.floor(bitmap.height*scale));
  const sx=width/bitmap.width,sy=height/bitmap.height;
  const project=(r:PdfRect)=>{const q=projectRectWithAffineTransform(r,inverse);return {x:q.x*sx,y:q.y*sy,width:q.width*sx,height:q.height*sy};};
  const restore=(r:PdfRect)=>projectRectWithAffineTransform({x:r.x/sx,y:r.y/sy,width:r.width/sx,height:r.height/sy},transform);
  canvas=new OffscreenCanvas(width,height);const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)return page;
  ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);ctx.drawImage(bitmap,0,0,width,height);
  const rgba=ctx.getImageData(0,0,width,height).data,gray=new Uint8Array(width*height);
  for(let i=0;i<gray.length;i++)gray[i]=Math.round(.299*rgba[4*i]+.587*rgba[4*i+1]+.114*rgba[4*i+2]);
  const lines=(analysis.lines??[]).filter(l=>l.pageIndex===source.pageIndex&&l.source!=='native-pdf').map(l=>({id:l.id,text:l.text,owner:l.blockId,box:project(l.bbox)}));
  const found=findRasterFigureEvidence({gray,width,height,lines,captions:anchors.map(b=>({id:b.id,box:project(b.rect),lineIds:b.lineIds!})),excluded:analysis.blocks.filter(b=>b.type==='table'&&b.source==='ocr-straight-rules').map(b=>project(b.rect))});
  throwIfAborted(signal,'publish source figure regions');
  if(!found.length)return page;
  const ids=new Set(found.map(f=>f.captionId));
  const regions=found.map(f=>restore(f.box));
  const physical=correction?regions.map(createScanSourceGeometry(correction).rect):regions;
  return {...page,sourceImageRegions:physical,...(correction?{scanAnalysisImageRegions:regions}:{}),blocks:page.blocks.map(b=>ids.has(b.id)?{...b,type:'caption' as const}:b)};
 }catch(error){throwIfAborted(signal,'inspect source figure regions');return {...page,warnings:[...(page.warnings??[]),'Source figure analysis incomplete; original editable OCR retained: '+String(error)]};}
 finally{bitmap?.close();if(canvas)canvas.width=canvas.height=0;}
}
