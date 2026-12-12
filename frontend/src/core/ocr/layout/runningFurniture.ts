import type {OcrPageResult,OcrAnyBlock} from '../types';
import type {WriterPageSetupV2,WriterSourceDocxFooter} from '../../writer-v2/types';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
type Entry={page:OcrPageResult;block:OcrAnyBlock;top:number;left:number;right:number;bottom:number;role:'header'|'footer';numberFormat?:'page-of'|'slash'};
type Furniture={ids:Set<string>;duplicateIds:Set<string>;setup:Partial<WriterPageSetupV2>};
const norm=(s:string)=>s.replace(/\s+/g,' ').trim();
const index=(p:OcrPageResult)=>p.pageIndex??p.pageNumber-1;
const parseNumber=(text:string)=>{
 const named=/^Page\s+(\d+)\s+of\s+(\d+)$/i.exec(text),slash=/^(\d+)\s*\/\s*(\d+)$/.exec(text);
 const match=named??slash;
 return match?{current:Number(match[1]),total:Number(match[2]),format:named?'page-of' as const:'slash' as const}:undefined;
};
const alignment=(e:Entry)=>Math.abs((e.left+e.right)/2-.5)<=.04?'center' as const:e.left>0.5?'right' as const:'left' as const;
const closeLane=(a:Entry,b:Entry)=>Math.abs(a.top-b.top)<=.012&&Math.abs(a.left-b.left)<=.018;
function addFooter(record:Furniture,e:Entry,isNumber:boolean){
 const width=e.page.width!,height=e.page.height!;
 const size=e.block.nativeFontSizePt??(e.bottom-e.top)*height;
 const existing=record.setup.sourceDocxFooter;
 const fontSize=Number.isFinite(size)&&size>=1&&size<=24?size:undefined;
 const runs=e.block.nativeTextRuns??[];
 const source:WriterSourceDocxFooter={...existing,
  top:Math.min(existing?.top??Infinity,e.top*height),
  bottom:Math.max(existing?.bottom??0,e.bottom*height),
  fontSize:existing?.fontSize??fontSize,
  fontFamily:existing?.fontFamily??(runs.length&&runs.every(r=>r.fontFamily===runs[0].fontFamily)?runs[0].fontFamily:undefined),
  bold:existing?.bold??(runs.length&&runs.every(r=>r.bold===runs[0].bold)?runs[0].bold:undefined),
  italic:existing?.italic??(runs.length&&runs.every(r=>r.italic===runs[0].italic)?runs[0].italic:undefined),
  ...(isNumber?{numberFormat:e.numberFormat,numberRight:e.right*width}:{textLeft:e.left*width})};
 record.setup.sourceDocxFooter=source;
}
/** Repeated exact text at a consistent physical edge, across at least three
 * distinct pages, establishes a running lane. A first/last-page alternate
 * footer can use that lane only with unique matching physical evidence.
 * OCR source records are never changed. */
export function inferRunningFurniture(pages:readonly OcrPageResult[]){
 const groups=new Map<string,Entry[]>();
 const physical=pages.filter(p=>p.geometryProvenance==='pdf-user-space-v2'&&p.viewportTransform&&p.width&&p.height);
 const indexes=new Set(pages.map(index)),complete=indexes.size===pages.length&&pages.every((_,i)=>indexes.has(i));
 const add=(key:string,e:Entry)=>{const list=groups.get(key)??[];list.push(e);groups.set(key,list);};
 for(const page of physical)for(const block of page.blocks){
  if(block.type!=='paragraph'&&block.type!=='heading'&&block.type!=='caption')continue;
  const text=norm(block.text??'');if(!text||text.length>120)continue;
  const r=projectRectWithAffineTransform(block.rect,page.viewportTransform!);
  if(r.height>page.height!*.06)continue;
  const role=r.y+r.height<=page.height!*.12?'header':r.y>=page.height!*.88?'footer':undefined;if(!role)continue;
  const number=parseNumber(text);
  const isNumber=role==='footer'&&complete&&number&&number.current===index(page)+1&&number.total===pages.length;
  const key=role+':'+(isNumber?'@page-number:'+number.format:text);
  add(key,{page,block,top:r.y/page.height!,bottom:(r.y+r.height)/page.height!,left:r.x/page.width!,right:(r.x+r.width)/page.width!,role,...(isNumber?{numberFormat:number.format}:{})});
 }
 const output=new Map<OcrPageResult,Furniture>();
 const pageCount=new Set(physical.map(index)).size;
 // Same text elsewhere on a page is NOT a duplicate. Require an identical
 // physical lane and strongly overlapping ink. Retain distinct occurrences.
 const coincident=(a:Entry,b:Entry)=>{
  const w=Math.min(a.right,b.right)-Math.max(a.left,b.left),h=Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top);
  const largest=Math.max((a.right-a.left)*(a.bottom-a.top),(b.right-b.left)*(b.bottom-b.top));
  return w>0&&h>0&&largest>0&&w*h/largest>=.75;
 };
 const duplicateOwners=new Map<Entry,Entry[]>();
 const distinctGroups=[...groups].map(([key,entries])=>{
  const byPage=new Map<number,Entry[]>();
  for(const entry of entries){const list=byPage.get(index(entry.page))??[];list.push(entry);byPage.set(index(entry.page),list);}
  const unique:Entry[]=[];
  for(const list of byPage.values()){
   const primary=list.find(e=>e.block.source==='native-pdf')??list[0];
   if(list.every(e=>e.page===primary.page&&coincident(primary,e))){
    unique.push(primary);duplicateOwners.set(primary,list.filter(e=>e!==primary));
   }else unique.push(...list);
  }
  return [key,unique] as const;
 });
 const groupsAccepted=distinctGroups.filter(([,g])=>{
  const ids=new Set(g.map(e=>index(e.page)));
  if(ids.size!==g.length||ids.size<3||ids.size*2<pageCount)return false;
  const spread=(n:number[])=>Math.max(...n)-Math.min(...n);
  return spread(g.map(e=>e.top))<=.012&&spread(g.map(e=>e.left))<=.018;
 });
 const addRecord=(e:Entry,isNumber:boolean)=>{
  const record=output.get(e.page)??{ids:new Set<string>(),duplicateIds:new Set<string>(),setup:{}};
  if(isNumber){if(record.setup.footerPageNumbers)return;record.setup.footerPageNumbers=true;addFooter(record,e,true);}
  else if(e.role==='header'){if(record.setup.runningHeader)return;record.setup.runningHeader=e.block.text;record.setup.runningHeaderAlignment=alignment(e);record.setup.runningHeaderRule=false;
   const size=e.block.nativeFontSizePt??(e.bottom-e.top)*e.page.height!;
   const runs=e.block.nativeTextRuns??[];
   record.setup.sourceDocxHeader={top:e.top*e.page.height!,bottom:e.bottom*e.page.height!,left:e.left*e.page.width!,right:e.right*e.page.width!,
    ...(Number.isFinite(size)&&size>=1&&size<=144?{fontSize:size}:{}),
    ...(runs.length&&runs.every(r=>r.fontFamily===runs[0].fontFamily)&&runs[0].fontFamily?{fontFamily:runs[0].fontFamily}:{}),
    ...(runs.length&&runs.every(r=>r.bold===runs[0].bold)&&runs[0].bold!==undefined?{bold:runs[0].bold}:{}),
    ...(runs.length&&runs.every(r=>r.italic===runs[0].italic)&&runs[0].italic!==undefined?{italic:runs[0].italic}:{})};
  }
  else {if(record.setup.runningFooter)return;record.setup.runningFooter=e.block.text;record.setup.runningFooterAlignment=alignment(e);addFooter(record,e,false);}
  record.ids.add(e.block.id);
  for(const duplicate of duplicateOwners.get(e)??[]){record.ids.add(duplicate.block.id);record.duplicateIds.add(duplicate.block.id);}
  output.set(e.page,record);
 };
 for(const [key,g] of groupsAccepted)for(const e of g)addRecord(e,key.includes(':@page-number:'));
 // Cover or final-sheet alternate footer: match an established repeated
 // text lane on the same physical sheet size. Never move ambiguous or
 // partial-range page-number readings out of the body.
 const lanes=groupsAccepted.filter(([key,g])=>g[0].role==='footer'&&!key.includes(':@page-number:')).map(([,g])=>g);
 for(const page of physical){
  if(!complete||![0,pages.length-1].includes(index(page))||output.get(page)?.setup.runningFooter)continue;
  const candidates=[...groups.values()].flat().filter(e=>e.page===page&&e.role==='footer'&&!parseNumber(norm(e.block.text??''))&&
   lanes.some(lane=>lane.every(other=>other.page.width===page.width&&other.page.height===page.height&&closeLane(e,other)))&&
   !page.blocks.some(b=>b.id!==e.block.id&&!output.get(page)?.ids.has(b.id)&&(()=>{
    const r=projectRectWithAffineTransform(b.rect,page.viewportTransform!);
    const top=e.top*page.height!,height=(e.bottom-e.top)*page.height!;
    return r.y+r.height>top-2*height&&r.y<(e.bottom*page.height!)+height;
   })()));
  if(candidates.length===1)addRecord(candidates[0],false);
 }
 return output;
}
