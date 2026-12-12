import type {RuledComponent} from '../../../../packages/table-pro/src/ruledComponents.js';
import {invertAffineMatrix} from '../../cad-geometry/matrix';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import {ruledTableFromGeometry} from '../nativeTableFromGeometry';
import type {OcrEnginePageInput} from '../engines/ocrEngineContract';
import type {OcrTableBlock,OcrWord,PdfRect} from '../types';

import type {CellInkEvidence} from './cellInk';
import {cloneNumericCellAlternative,type NumericCellAlternative} from '../engines/normalizedCellEvidence';
export interface RasterRuleEvidence {components:RuledComponent[];tolerance:number;cellInk?:CellInkEvidence[];numericCellAlternatives?:NumericCellAlternative[]}
const valid=(b:PdfRect)=>[b.x,b.y,b.width,b.height].every(Number.isFinite)&&b.width>0&&b.height>0;
const contains=(a:PdfRect,b:PdfRect,t:number)=>b.x>=a.x-t&&b.y>=a.y-t&&b.x+b.width<=a.x+a.width+t&&b.y+b.height<=a.y+a.height+t;
const centerInside=(a:PdfRect,b:PdfRect)=>b.x+b.width/2>=a.x&&b.x+b.width/2<=a.x+a.width&&b.y+b.height/2>=a.y&&b.y+b.height/2<=a.y+a.height;
/** Existing Table Pro ruled topology, with source PDF geometry restored from
 * the same OCR raster. Preserve merged masters and all positioned readings. */
export function rasterRuledTables(page:OcrEnginePageInput,words:readonly OcrWord[],evidence?:RasterRuleEvidence):OcrTableBlock[]{
 const t=page.pixelToPdfTransform,inv=t&&invertAffineMatrix([...t]);
 if(!t||!inv||!evidence||!Number.isFinite(evidence.tolerance)||evidence.tolerance<=0)return [];
 const counts=new Map<string,number>();for(const w of words)if(w.pageIndex===page.pageIndex)counts.set(w.id,(counts.get(w.id)??0)+1);
 const items=words.filter(w=>w.pageIndex===page.pageIndex&&w.text.trim()&&valid(w.bbox)).map(word=>({word,box:projectRectWithAffineTransform(word.bbox,inv)}));
 const tables:OcrTableBlock[]=[];
 for(const {region,lines} of evidence.components){
  if(!valid(region))continue;
  const nearby=items.filter(({box})=>centerInside(region,box));
  if(nearby.some(({word})=>counts.get(word.id)!==1))continue;
  let local=nearby.filter(({box})=>contains(region,box,evidence.tolerance));
  // Measured grids with sparse or missing OCR readings remain physical drafts.
  const reconstruct=(selected:typeof local)=>ruledTableFromGeometry({region,lines,words:selected.map(i=>i.word),pageIndex:page.pageIndex,source:'ocr-straight-rules',transform:inv,tolerance:evidence.tolerance});
  let table=reconstruct(local);
  if(!table)continue;
  const byPixelId=new Map(local.map(i=>[i.word.id,i.box]));
  const ownership=(candidate:OcrTableBlock,selected:typeof local)=>{
   const ids=candidate.rows.flatMap(row=>row.cells.flatMap(cell=>cell.wordIds??[]));
   const expected=new Set(selected.map(i=>i.word.id));
   if(ids.length!==expected.size||new Set(ids).size!==expected.size||ids.some(id=>!expected.has(id)))return;
   return new Map(candidate.rows.flatMap(row=>row.cells.flatMap(cell=>(cell.wordIds??[]).map(id=>[id,cell] as const))));
  };
  const first=ownership(table,local);
  if(!first)continue;
  const crossing=new Set([...first].filter(([id,cell])=>!contains(cell.bbox,byPixelId.get(id)!,evidence.tolerance)).map(([id])=>id));
  if(crossing.size){
   // One unresolved OCR word must not discard a measured physical grid.
   // Only unambiguous owners are rebuilt. The original words remain in
   // page recognition/prose; never crop, split or rewrite their literals.
   const retained=local.filter(i=>!crossing.has(i.word.id));
   const recovered=reconstruct(retained);
   if(!recovered)continue;
   const shape=(v:OcrTableBlock)=>JSON.stringify(v.rows.map(row=>row.cells.map(c=>[c.id,c.bbox,c.rowSpan,c.colSpan])));
   const second=ownership(recovered,retained);
   if(!second||shape(recovered)!==shape(table)||[...second].some(([id,cell])=>cell.id!==first.get(id)?.id||!contains(cell.bbox,byPixelId.get(id)!,evidence.tolerance)))continue;
   table=recovered;local=retained;
  }
  const unresolved=nearby.length-local.length;
  const cells=table.rows.flatMap(row=>row.cells);
  const restore=(r:PdfRect)=>projectRectWithAffineTransform(r,t);
  const byId=new Map(local.map(({word})=>[word.id,word]));
  const inkAt=(box:PdfRect)=>{const hits=(evidence.cellInk??[]).filter(e=>(['x','y','width','height'] as const).every(k=>Math.abs(e.box[k]-box[k])<.01));return hits.length===1?hits[0].kind:undefined;};
  const rows=table.rows.map(row=>({...row,cells:row.cells.map(cell=>{
   const bbox=restore(cell.bbox),owned=(cell.wordIds??[]).flatMap(id=>byId.get(id)??[]);
   const display=page.viewportTransform;
   let inferredInkLeft:number|undefined;
   if(display&&owned.length){
    const b=projectRectWithAffineTransform(bbox,display),ink=owned.map(w=>projectRectWithAffineTransform(w.bbox,display));
    if(ink.every(q=>contains(b,q,.1))&&Math.max(...ink.map(q=>q.y))<Math.min(...ink.map(q=>q.y+q.height)))inferredInkLeft=Math.max(0,Math.min(...ink.map(q=>q.x))-b.x);
   }
   const rasterInkKind=inkAt(cell.bbox);
   const candidates=(evidence.numericCellAlternatives??[]).flatMap(a=>{
    const v=cloneNumericCellAlternative(a);return v&&(['x','y','width','height'] as const).every(k=>Math.abs(v.box[k]-cell.bbox[k])<.01)?[v]:[];
   });
   // Only the same unique, still-current source reading may receive the
   // corroborated decimal. Preserve the original word and audit evidence.
   const alternative=rasterInkKind==='visible-ink'&&owned.length===1&&candidates.length===1&&cell.text===owned[0].text&&cell.text===candidates[0].originalText?candidates[0]:undefined;
   return {...cell,bbox,...(rasterInkKind?{rasterInkKind}:{}),...(inferredInkLeft===undefined?{}:{inferredInkLeft}),...(alternative?{text:alternative.text,runs:undefined,rasterNumericAlternative:alternative}:{})};
  })}));
  const rect=restore(table.rect);
  const sampled=rows.flatMap(row=>row.cells),quiet=sampled.filter(cell=>cell.rasterInkKind==='quiet-interior');
  const quietEmpty=quiet.filter(cell=>!cell.text.trim()).length,conflict=quiet.length-quietEmpty;
  const unread=cells.filter(cell=>!cell.text.trim()).length-quietEmpty;
  tables.push({...table,rect,bbox:rect,rows,text:rows.map(row=>row.cells.map(c=>c.text).join('\t')).join('\n'),readingWarnings:[...(table.readingWarnings??[]),...sampled.flatMap(c=>c.rasterNumericAlternative?['Source numeric alternative “'+c.rasterNumericAlternative.originalText+'” → “'+c.text+'” observed at two scales with measured separator ink; original word retained for review.']:[]),...(quietEmpty?[quietEmpty+' cell interior(s) have no recognized text and low observed contrast; candidate blank, not verified.']:[]),...(conflict?[conflict+' cell reading(s) conflict with a quiet interior; original reading retained for review.']:[]),...(unread?[unread+' printed cell(s) have no recognized text; inspect original pixels to distinguish blank from unread.']:[]),...(unresolved?[unresolved+' recognized word(s) cross a printed boundary; retained outside cell ownership for review. Inspect source grid and readings.']:[])]});
 }
 const claims=new Map<string,number>(),tableIds=new Map<string,number>();
 for(const table of tables){
  tableIds.set(table.id,(tableIds.get(table.id)??0)+1);
  for(const id of table.wordIds??[])claims.set(id,(claims.get(id)??0)+1);
 }
 // A geometry-only draft has no word claims, but competing duplicate frames
 // must still not publish two editable copies of the same physical grid.
 return tables.filter(table=>tableIds.get(table.id)===1&&(table.wordIds??[]).every(id=>claims.get(id)===1));
}
