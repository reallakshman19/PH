import type {OcrAffineTransform,OcrPageResult,PdfRect} from '../types';
import {cloneOcrAffineTransform,projectRectWithAffineTransform} from '../ocrViewportGeometry';
import {cloneScanBoundaryMap,scanToSource,sourceScanEnvelope,type ScanBoundaryMap} from './scanBoundaryMap';
export interface ScanBoundaryCorrection {map:ScanBoundaryMap;width:number;height:number;pixelToPdf:OcrAffineTransform}
export function cloneScanBoundaryCorrection(value:unknown):ScanBoundaryCorrection|undefined{
 if(!value||typeof value!=='object')return;const c=value as ScanBoundaryCorrection;
 const map=cloneScanBoundaryMap(c.map),t=cloneOcrAffineTransform(c.pixelToPdf);
 if(!map||!t||!Number.isSafeInteger(c.width)||!Number.isSafeInteger(c.height)||c.width<=0||c.height<=0||!Number.isFinite(t[0]*t[3]-t[1]*t[2])||t[0]*t[3]-t[1]*t[2]===0)return;
 return {map,width:c.width,height:c.height,pixelToPdf:t};
}
export function createScanSourceGeometry(c:ScanBoundaryCorrection){
 const [a,b,d,e,f,g]=c.pixelToPdf,det=a*e-b*d;
 const inv:OcrAffineTransform=[e/det,-b/det,-d/det,a/det,(d*g-e*f)/det,(b*f-a*g)/det];
 const apply=(t:OcrAffineTransform,x:number,y:number):[number,number]=>[t[0]*x+t[2]*y+t[4],t[1]*x+t[3]*y+t[5]];
 const point=(x:number,y:number)=>{const [u,v]=apply(inv,x,y),p=scanToSource(c.map,u/c.width,v/c.height);return apply(c.pixelToPdf,p[0]*c.width,p[1]*c.height);};
 const rect=(r:PdfRect)=>{const p=projectRectWithAffineTransform(r,inv),[x0,y0,x1,y1]=sourceScanEnvelope(c.map,p.x/c.width,p.y/c.height,(p.x+p.width)/c.width,(p.y+p.height)/c.height);return projectRectWithAffineTransform({x:x0*c.width,y:y0*c.height,width:(x1-x0)*c.width,height:(y1-y0)*c.height},c.pixelToPdf);};
 return {point,rect};
}
/** Geometry is structured in the corrected analysis plane first; every
 * persisted/interactive source rectangle is then restored to physical PDF.
 * The analysis geometry remains explicitly separate for later reconstruction. */
export function restoreScanGeometry(page:OcrPageResult,correction?:ScanBoundaryCorrection):OcrPageResult{
 if(!correction||page.scanBoundaryCorrection)return page;
 const c=cloneScanBoundaryCorrection(correction);if(!c)return page;
 const {rect,point}=createScanSourceGeometry(c);
 return {...page,scanBoundaryCorrection:c,
  words:page.words?.map(w=>({...w,scanAnalysisBox:{...w.bbox},bbox:rect(w.bbox),rasterEvidence:w.rasterEvidence?{...w.rasterEvidence,symbols:w.rasterEvidence.symbols.map(s=>({...s,sourcePdfBox:rect(projectRectWithAffineTransform(s.pixelBox,w.rasterEvidence!.pixelToPdf))}))}:undefined})),
  lines:page.lines?.map(l=>{
   const b=l.rasterBaseline;let baseline=b;
   if(b){const origin=point(...b.origin),end=point(b.origin[0]+b.axis[0],b.origin[1]+b.axis[1]),x=end[0]-origin[0],y=end[1]-origin[1],n=Math.hypot(x,y);baseline=n>0?{kind:'ocr-estimate',origin,axis:[x/n,y/n]}:undefined;}
   return {...l,scanAnalysisBox:{...l.bbox},bbox:rect(l.bbox),...(l.rect?{rect:rect(l.rect)}:{}),rasterBaseline:baseline};
  }),
  blocks:page.blocks.map(b=>({...b,scanAnalysisBox:{...b.rect},rect:rect(b.rect),...(b.bbox?{bbox:rect(b.bbox)}:{}),...(b.rows?{rows:b.rows.map(r=>({...r,cells:r.cells.map(cell=>({...cell,scanAnalysisBox:{...cell.bbox},bbox:rect(cell.bbox),inferredInkLeft:undefined}))}))}:{})})),
 };
}
