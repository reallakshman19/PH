import type {OcrAnyBlock,OcrPageResult,PdfRect} from '../types';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
export interface RasterTextSample {text:string;box:PdfRect}
export interface RasterLineEvidence {text:string;box:PdfRect;words:RasterTextSample[]}
export interface RasterTextEvidence {lines:RasterLineEvidence[];text:string}
export interface RasterCellEvidence extends RasterTextEvidence {box:PdfRect}
const normal=(s:string)=>s.replace(/\s+/gu,' ').trim();
const valid=(b:PdfRect)=>[b.x,b.y,b.width,b.height].every(Number.isFinite)&&b.width>0&&b.height>0;
const within=(a:PdfRect,b:PdfRect)=>b.x>=a.x-.1&&b.y>=a.y-.1&&b.x+b.width<=a.x+a.width+.1&&b.y+b.height<=a.y+a.height+.1;
/** Physical raster measurements are not native font identities. They are
 * consumed only by Layout; original source readings and Flow stay intact. */
export function createRasterTypographyEvidence(page:OcrPageResult):(block:OcrAnyBlock)=>{rasterText?:RasterTextEvidence;rasterCells?:Array<Array<RasterCellEvidence|undefined>>}{
 const t=page.viewportTransform;
 if(page.pageType!=='scanned'||page.geometryProvenance!=='pdf-user-space-v2'||!t)return ()=>({});
 const words=new Map((page.words??[]).map(w=>[w.id,w])),lines=new Map((page.lines??[]).map(l=>[l.id,l]));
 const duplicate=new Set<string>(),seen=new Set<string>();for(const w of page.words??[]){if(seen.has(w.id))duplicate.add(w.id);seen.add(w.id);}
 const claims=new Map<string,number>();for(const b of page.blocks)for(const id of new Set(b.wordIds??[]))claims.set(id,(claims.get(id)??0)+1);
 const display=(r:PdfRect)=>projectRectWithAffineTransform(r,t);
 const samples=(ids:readonly string[],outer:PdfRect)=>{
  if(!ids.length||new Set(ids).size!==ids.length)return;
  const selected=ids.map(id=>words.get(id));
  if(selected.some((w,i)=>!w||duplicate.has(ids[i])||claims.get(ids[i])!==1||w.source==='native-pdf'||w.pageIndex!==(page.pageIndex??page.pageNumber-1)||!w.text.trim()||!valid(w.bbox)||!within(outer,w.bbox)))return;
  return selected.map(w=>({text:w!.text,box:display(w!.bbox)}));
 };
 return (block:OcrAnyBlock):{rasterText?:RasterTextEvidence;rasterCells?:Array<Array<RasterCellEvidence|undefined>>}=>{
  if(block.source==='native-pdf'||!valid(block.rect))return {};
  if(block.type==='table'&&block.source==='ocr-straight-rules'&&block.rows){
   return {rasterCells:block.rows.map(row=>row.cells.map(c=>{
    const ws=samples(c.wordIds??[],c.bbox);if(!ws||normal(ws.map(w=>w.text).join(' '))!==normal(c.text)||!valid(c.bbox))return undefined;
    if(Math.max(...ws.map(w=>w.box.y))>=Math.min(...ws.map(w=>w.box.y+w.box.height)))return undefined;
    const x=Math.min(...ws.map(w=>w.box.x)),y=Math.min(...ws.map(w=>w.box.y)),box={x,y,width:Math.max(...ws.map(w=>w.box.x+w.box.width))-x,height:Math.max(...ws.map(w=>w.box.y+w.box.height))-y};
    return {text:c.text,box:display(c.bbox),lines:[{text:c.text,box,words:ws}]};
   }))};
  }
  if(!['paragraph','heading','caption'].includes(block.type)||!block.wordIds?.length||!block.lineIds?.length)return {};
  const owned=new Set(block.wordIds),ls=block.lineIds.map(id=>lines.get(id));
  if(ls.some(l=>!l||!l.wordIds.length||l.wordIds.some(id=>!owned.has(id))||!valid(l.bbox)))return {};
  const all=ls.flatMap(l=>l!.wordIds);if(all.length!==owned.size||new Set(all).size!==all.length)return {};
  const evidence:RasterLineEvidence[]=[];
  for(const l of ls){const ws=samples(l!.wordIds,block.rect);if(!ws||normal(ws.map(w=>w.text).join(' '))!==normal(l!.text))return {};evidence.push({text:l!.text,box:display(l!.bbox),words:ws});}
  if(normal(evidence.map(l=>l.text).join(' '))!==normal(block.text??'')||evidence.some((l,i)=>i>0&&l.box.y<=evidence[i-1].box.y))return {};
  return {rasterText:{text:block.text??'',lines:evidence}};
 };
}
