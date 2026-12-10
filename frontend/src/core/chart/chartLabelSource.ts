import { invertAffineMatrix, transformPoint } from '../cad-geometry/matrix';
import { readNativePageTextContent } from '../document-source/nativePageTextContent';
import type { AffineMatrix2D } from '../cad-geometry/types';
import type { OcrRegion } from '../ocr/ocrRegionModel';
import { loadPdfDocumentForOcrRasterizer, rasterizedPdfPageToOcrEnginePageInput, type RasterizedPdfPage } from '../ocr/pdfPageRasterizer';
import { convertTextContentToOcrPageResult, type PdfNativeTextItem } from '../ocr/ocrPdfSourceBridge';
import { extractScaleOneViewportTransform } from '../ocr/ocrViewportGeometry';
import { runOcrRegion } from '../ocr/ocrRegionRunner';
import type { OcrWord } from '../ocr/types';
import { calibrateLabels,axisMultiplier, type Label,type AxisFit } from './autoCalibration';
import type { Plot } from './rasterChart';
import { readVerticalScaleWords } from './rotatedAxisLabels';
import { readGridTickLabels } from './gridTickLabels';
export async function autoChartAxes(bytes:Uint8Array,crop:RasterizedPdfPage,region:OcrRegion,plot:Plot,signal:AbortSignal){
 const inverse=crop.pixelToPdfTransform&&invertAffineMatrix([...crop.pixelToPdfTransform] as AffineMatrix2D);
 if(!inverse)throw new Error('Crop coordinate mapping unavailable.');
 const labels=(words:OcrWord[]):Label[]=>words.map(w=>{
  const p=transformPoint({x:w.bbox.x+w.bbox.width/2,y:w.bbox.y+w.bbox.height/2},inverse);
  return {text:w.text,x:p.x/crop.rasterWidth,y:p.y/crop.rasterHeight};
 }).filter(l=>l.x>=0&&l.x<=1&&l.y>=0&&l.y<=1);
 let native:Label[]=[];
 const doc=await loadPdfDocumentForOcrRasterizer(bytes);
 try{
  signal.throwIfAborted();
  const page=await doc.getPage(region.pageIndex+1),viewport=page.getViewport({scale:1}),content=page.getTextContent?await readNativePageTextContent(page,'raw',()=>page.getTextContent!({disableNormalization:true}),signal,'read native chart labels'):undefined;
  if(content)native=labels(convertTextContentToOcrPageResult({pageIndex:region.pageIndex,width:viewport.width,height:viewport.height,viewportTransform:extractScaleOneViewportTransform(viewport),items:content.items.filter((i):i is PdfNativeTextItem=>!!i&&typeof i==='object'&&'str' in i)}).words??[]);
 }finally{await doc.destroy?.();}
 signal.throwIfAborted();
 const initial=calibrateLabels(native,plot);
 if(initial.x&&initial.y&&!initial.x.ambiguous&&!initial.y.ambiguous)return {...initial,labels:native};
 let scannedLabels:Label[]=[];
 let recognitionError:unknown;
 try{
  const ocr=await runOcrRegion({documentFingerprint:region.documentFingerprint,region:{...region,mode:'text'},page:rasterizedPdfPageToOcrEnginePageInput(crop),engineId:'tesseract-js',profileId:'region-only',signal});
  signal.throwIfAborted();
  if(ocr.pageResult.geometryProvenance==='pdf-user-space-v2')scannedLabels=labels(ocr.pageResult.words??[]);
 }catch(error){signal.throwIfAborted();recognitionError=error;}
 const combined=[...native,...scannedLabels.filter(l=>!native.some(n=>n.text===l.text&&Math.hypot(n.x-l.x,n.y-l.y)<.02))];
 const scanned=calibrateLabels(scannedLabels,plot);
 const better=(a:AxisFit|null,b:AxisFit|null)=>!a||b&&(b.count>a.count||b.count===a.count&&b.residual+1e-5<a.residual)?b:a;
 const fits={x:better(initial.x,scanned.x),y:better(initial.y,scanned.y)};
 const missing=(['x','y'] as const).filter(key=>!fits[key]||fits[key]!.count<3||fits[key]!.ambiguous);
 if(missing.length||axisMultiplier(combined,plot,'x')===undefined){
  try{
   const ticks=await readGridTickLabels(crop,plot,missing,axisMultiplier(combined,plot,'x')===undefined,signal);
   const targeted=calibrateLabels(ticks,plot);
   const joint=calibrateLabels([...combined,...ticks],plot);
   for(const key of missing)fits[key]=better(better(fits[key],targeted[key]),joint[key]);
   combined.push(...ticks);
  }catch(error){signal.throwIfAborted();recognitionError??=error;}
 }
 if(axisMultiplier(combined,plot,'y')===undefined){
  try{combined.push(...await readVerticalScaleWords(crop,plot,region.documentFingerprint,signal));}
  catch(error){signal.throwIfAborted();recognitionError??=error;}
 }
 for(const key of ['x','y'] as const){const fit=fits[key];if(fit)fit.axis.multiplier=axisMultiplier(combined,plot,key);}
 if(!fits.x&&!fits.y&&!combined.length&&recognitionError)throw recognitionError;
 return {...fits,labels:combined};
}
