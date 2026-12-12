import type {OcrPageResult,PdfRect} from '../types';
import {cloneScanBoundaryCorrection,createScanSourceGeometry} from './scanSourceGeometry';
/** Read-only corrected geometry for semantic layout. Revalidate current
 * physical bounds before reuse; edits or mixed/foreign records continue
 * through their ordinary source projection. No source record is replaced. */
export function projectScanAnalysisPage(page:OcrPageResult):OcrPageResult{
 if(page.pageType!=='scanned'||page.geometryProvenance!=='pdf-user-space-v2')return page;
 const c=cloneScanBoundaryCorrection(page.scanBoundaryCorrection);if(!c)return page;
 const {rect}=createScanSourceGeometry(c);
 const same=(source:PdfRect,analysis?:PdfRect)=>{
  if(!analysis||![analysis.x,analysis.y,analysis.width,analysis.height].every(Number.isFinite)||analysis.width<0||analysis.height<0)return false;
  const p=rect(analysis);
  return (['x','y','width','height'] as const).every(k=>Number.isFinite(source[k])&&Math.abs(source[k]-p[k])<1e-5);
 };
 const sourceImages=page.sourceImageRegions??[],analysisImages=page.scanAnalysisImageRegions??[];
 if(sourceImages.length!==analysisImages.length||sourceImages.some((image,i)=>!same(image,analysisImages[i])))return page;
 if((page.words??[]).some(w=>w.source==='native-pdf'||!same(w.bbox,w.scanAnalysisBox))||
 (page.lines??[]).some(l=>l.source==='native-pdf'||!same(l.bbox,l.scanAnalysisBox))||
 page.blocks.some(b=>b.source==='native-pdf'||!same(b.rect,b.scanAnalysisBox)||(b.rows??[]).some(r=>r.cells.some(cell=>!same(cell.bbox,cell.scanAnalysisBox)))))return page;
 return {...page,
  ...(sourceImages.length?{sourceImageRegions:analysisImages.map(r=>({...r}))}:{}),
  words:page.words?.map(w=>({...w,bbox:{...w.scanAnalysisBox!},rasterEvidence:w.rasterEvidence?{...w.rasterEvidence,symbols:w.rasterEvidence.symbols.map(s=>({...s,sourcePdfBox:undefined}))}:undefined})),
  lines:page.lines?.map(l=>({...l,bbox:{...l.scanAnalysisBox!},rect:l.rect?{...l.scanAnalysisBox!}:undefined,rasterBaseline:undefined})),
  blocks:page.blocks.map(b=>({...b,rect:{...b.scanAnalysisBox!},bbox:b.bbox?{...b.scanAnalysisBox!}:undefined,...(b.rows?{rows:b.rows.map(r=>({...r,cells:r.cells.map(cell=>({...cell,bbox:{...cell.scanAnalysisBox!}}))}))}:{})})),
 };
}
