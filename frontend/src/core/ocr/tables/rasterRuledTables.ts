import type {RuledComponent} from '../../../../packages/table-pro/src/ruledComponents.js';
import {invertAffineMatrix} from '../../cad-geometry/matrix';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import {ruledTableFromGeometry} from '../nativeTableFromGeometry';
import type {OcrEnginePageInput} from '../engines/ocrEngineContract';
import type {OcrTableBlock,OcrWord,PdfRect} from '../types';

export interface RasterRuleEvidence {components:RuledComponent[];tolerance:number}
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
  const local=items.filter(({box})=>centerInside(region,box));
  if(local.length<4||local.some(({word,box})=>counts.get(word.id)!==1||!contains(region,box,evidence.tolerance)))continue;
  const table=ruledTableFromGeometry({region,lines,words:local.map(i=>i.word),pageIndex:page.pageIndex,source:'ocr-straight-rules',transform:inv,tolerance:evidence.tolerance});
  if(!table)continue;
  const byPixelId=new Map(local.map(i=>[i.word.id,i.box]));
  const cells=table.rows.flatMap(row=>row.cells),ids=cells.flatMap(cell=>cell.wordIds??[]);
  if(ids.length!==local.length||new Set(ids).size!==local.length||cells.some(cell=>(cell.wordIds??[]).some(id=>{const b=byPixelId.get(id);return !b||!contains(cell.bbox,b,evidence.tolerance);})))continue;
  const restore=(r:PdfRect)=>projectRectWithAffineTransform(r,t);
  const byId=new Map(local.map(({word})=>[word.id,word]));
  const rows=table.rows.map(row=>({...row,cells:row.cells.map(cell=>{
   const bbox=restore(cell.bbox),owned=(cell.wordIds??[]).flatMap(id=>byId.get(id)??[]);
   const display=page.viewportTransform;
   let inferredInkLeft:number|undefined;
   if(display&&owned.length){
    const b=projectRectWithAffineTransform(bbox,display),ink=owned.map(w=>projectRectWithAffineTransform(w.bbox,display));
    if(ink.every(q=>contains(b,q,.1))&&Math.max(...ink.map(q=>q.y))<Math.min(...ink.map(q=>q.y+q.height)))inferredInkLeft=Math.max(0,Math.min(...ink.map(q=>q.x))-b.x);
   }
   return {...cell,bbox,...(inferredInkLeft===undefined?{}:{inferredInkLeft})};
  })}));
  const rect=restore(table.rect);
  const unread=cells.filter(cell=>!cell.text.trim()).length;
  tables.push({...table,rect,bbox:rect,rows,text:rows.map(row=>row.cells.map(c=>c.text).join('\t')).join('\n'),readingWarnings:[...(table.readingWarnings??[]),...(unread?[unread+' printed cell(s) have no recognized text; inspect original pixels to distinguish blank from unread.']:[])]});
 }
 const claims=new Map<string,number>();for(const table of tables)for(const id of table.wordIds??[])claims.set(id,(claims.get(id)??0)+1);
 return tables.filter(table=>(table.wordIds??[]).every(id=>claims.get(id)===1));
}
