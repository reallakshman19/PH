import type {OcrPageResult,OcrWord} from '../types';
import type {SourceColumnPlan} from './sourceColumnProjection';
import {measureBodyColumnGroups,sortPageBlocksInReadingOrder} from '../layout/readingOrderSorter';
import {currentRasterSymbols} from '../engines/rasterSymbolEvidence';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';

type Furniture=Omit<SourceColumnPlan,'columns'>;
/** Reuse measured page gutters for raster body columns. This initial
 * projection handles witnessed two-lane pages, including a single page
 * without running furniture. Unknown spanning blocks stay in normal text.
 * Never label raster readings as native glyphs or remove unproven headings. */
function legacyRasterSourceColumns(page:OcrPageResult,furniture?:Furniture):SourceColumnPlan|undefined{
 if(page.pageType!=='scanned'||page.geometryProvenance!=='pdf-user-space-v2'||!page.viewportTransform)return;
 const width=page.width,height=page.height;
 if(typeof width!=='number'||typeof height!=='number'||!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)return;
 const ids=new Set(furniture?.ids??[]),blocks=page.blocks.filter(b=>!ids.has(b.id));
 const words=new Map<string,OcrWord[]>(),claims=new Map<string,number>();
 for(const w of page.words??[]){const a=words.get(w.id)??[];a.push(w);words.set(w.id,a);}
 for(const b of page.blocks)for(const id of new Set([...(b.wordIds??[]),...(b.type==='table'?(b.rows??[]).flatMap(r=>r.cells.flatMap(c=>c.wordIds??[])):[])]))claims.set(id,(claims.get(id)??0)+1);
 const index=page.pageIndex??page.pageNumber-1;
 if(new Set(blocks.map(b=>b.id)).size!==blocks.length)return;
 // Require current, uniquely owned readings and symbol evidence somewhere
 // in each block. No inferred text, table or figure classification here.
 for(const b of blocks){
  if(b.type==='figure'&&b.source==='ocr-raster-figure'&&!b.wordIds?.length&&page.sourceImageRegions?.some(r=>(['x','y','width','height'] as const).every(k=>r[k]===b.rect[k])))continue;
  const measuredTable=b.type==='table'&&b.source==='ocr-straight-rules'&&!!b.rows?.length;
  if(b.source==='native-pdf'||(!measuredTable&&!['paragraph','heading','caption','list','equation'].includes(b.type))||(!measuredTable&&!b.text?.trim())||!b.wordIds?.length||new Set(b.wordIds).size!==b.wordIds.length)return;
  if(measuredTable){const cellIds=b.rows!.flatMap(r=>r.cells.flatMap(c=>c.wordIds??[]));if(cellIds.length!==b.wordIds.length||new Set(cellIds).size!==cellIds.length||cellIds.some(id=>!b.wordIds!.includes(id)))return;}
  const rect=projectRectWithAffineTransform(b.rect,page.viewportTransform);
  if(![rect.x,rect.y,rect.width,rect.height].every(Number.isFinite)||rect.x<0||rect.y<0||rect.width<=0||rect.height<=0||rect.x+rect.width>width+.1||rect.y+rect.height>height+.1)return;
  const owned=b.wordIds.map(id=>words.get(id));
  if(owned.some((ws,i)=>ws?.length!==1||claims.get(b.wordIds![i])!==1||ws[0].pageIndex!==index||ws[0].source==='native-pdf'||(page.pageId&&ws[0].pageId!==page.pageId)))return;
  if(!owned.some(ws=>currentRasterSymbols(ws![0])?.length))return;
  if(owned.some(ws=>{const r=projectRectWithAffineTransform(ws![0].bbox,page.viewportTransform!);return ![r.x,r.y,r.width,r.height].every(Number.isFinite)||r.width<=0||r.height<=0||r.x<rect.x-.1||r.y<rect.y-.1||r.x+r.width>rect.x+rect.width+.1||r.y+r.height>rect.y+rect.height+.1;}))return;
 }
 const body={...page,blocks},lanes=measureBodyColumnGroups(body);
 if(!lanes||lanes.before.length||lanes.after.length)return;
 const ordered=[...lanes.left,...lanes.right],actual=sortPageBlocksInReadingOrder(body).blocks;
 if(ordered.length!==blocks.length||ordered.some((item,i)=>item.block.id!==actual[i]?.id))return;
 const left=Math.min(...lanes.left.map(i=>i.x)),right=Math.min(...lanes.right.map(i=>i.x));
 const columnWidth=Math.max(...lanes.left.map(i=>i.right-left),...lanes.right.map(i=>i.right-right)),gap=right-left-columnWidth,marginRight=width-right-columnWidth;
 if(columnWidth<=0||gap<12||marginRight<0)return;
 const marginTop=Math.min(...ordered.map(i=>i.y)),columns=new Map<string,0|1>();
 for(const i of lanes.left)columns.set(i.block.id,0);
 for(const i of lanes.right)columns.set(i.block.id,1);
 return {ids,duplicateIds:new Set(furniture?.duplicateIds??[]),columns,setup:{...furniture?.setup,marginLeft:left,marginRight,marginTop,sourceDocxColumns:{left,right,width:columnWidth,gap}}};
}

import {rasterBodyPlan} from '../layout/rasterRegionModel';
/** Project the common line-derived region model into native Word columns.
 * Keep measured unequal widths and edge text; never compress or crop content. */
function sharedRasterSourceColumns(page:OcrPageResult,furniture?:Furniture):SourceColumnPlan|undefined{
 const p=rasterBodyPlan(page);if(!p||!page.width||!page.height)return;
 const edges=[...p.header,...p.footer];
 if(edges.some(i=>!i.b.text?.trim()||!['paragraph','heading','caption'].includes(i.b.type)))return;
 const header=p.header.slice().sort((a,b)=>a.r.x-b.r.x),footer=p.footer.slice().sort((a,b)=>a.r.x-b.r.x);
 const headerText=header.map(i=>i.b.text).join(' '),footerText=footer.map(i=>i.b.text).join(' ');
 const top=header.length?Math.min(...header.map(i=>i.r.y)):0,bottom=header.length?Math.max(...header.map(i=>i.r.y+i.r.height)):0;
 const footerTop=footer.length?Math.min(...footer.map(i=>i.r.y)):page.height,footerBottom=footer.length?Math.max(...footer.map(i=>i.r.y+i.r.height)):page.height;
 return {ids:new Set(edges.map(i=>i.b.id)),duplicateIds:new Set(furniture?.duplicateIds??[]),columns:p.columns,setup:{...furniture?.setup,
  marginLeft:p.x0,marginRight:page.width-p.x1-p.rightWidth,marginTop:p.top,
  marginBottom:footer.length?page.height-footerTop+(footerBottom-footerTop):Math.max(0,page.height-p.bottom),
  ...(header.length?{runningHeader:headerText,runningHeaderAlignment:'left',runningHeaderRule:false,sourceDocxHeader:{top,bottom,left:header[0].r.x,right:Math.max(...header.map(i=>i.r.x+i.r.width)),fontSize:bottom-top}}:{}),
  ...(footer.length?{runningFooter:footerText,runningFooterAlignment:'center',footerPageNumbers:false,sourceDocxFooter:{top:footerTop,bottom:footerBottom,fontSize:footerBottom-footerTop}}:{}),
  sourceDocxColumns:{left:p.x0,right:p.x1,width:p.width,rightWidth:p.rightWidth,gap:p.gap}}};
}
export function orderRasterRegions(page:OcrPageResult):OcrPageResult{
 const p=rasterBodyPlan(page);return p?{...page,blocks:[...p.header,...p.left,...p.right,...p.footer].map(i=>i.b),structureReadingOrder:true}:page;
}

export function projectRasterSourceColumns(page:OcrPageResult,furniture?:Furniture):SourceColumnPlan|undefined{return sharedRasterSourceColumns(page,furniture)??legacyRasterSourceColumns(page,furniture);}
