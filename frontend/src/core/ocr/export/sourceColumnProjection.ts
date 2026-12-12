import type { OcrPageResult } from '../types';
import type { WriterPageSetupV2 } from '../../writer-v2/types';
import { measureEdgeSeparatedColumns } from '../layout/readingOrderSorter';

type Lanes=NonNullable<ReturnType<typeof measureEdgeSeparatedColumns>>;
type Item=Lanes['before'][number];
export interface SourceColumnPlan {
 ids:Set<string>;
 duplicateIds:Set<string>;
 columns:Map<string,0|1>;
 setup:Partial<WriterPageSetupV2>;
}
const norm=(s:string)=>s.replace(/\s+/g,' ').trim();
const textOf=(i:Item)=>norm(i.block.text??'');
function footerKey(i:Item,pageIndex:number){
 const text=textOf(i),found=[...text.matchAll(/\bpage\s+(\d+)\b/gi)];
 if(!found.length)return text;
 if(found.length!==1||Number(found[0][1])!==pageIndex+1)return undefined;
 return text.replace(/\bpage\s+\d+\b/i,'PAGE #');
}
function styleOf(i:Item){
 const runs=i.block.nativeTextRuns??[];
 const same=<K extends 'fontFamily'|'bold'|'italic'>(k:K)=>runs.length&&runs.every(r=>r[k]===runs[0][k])?runs[0][k]:undefined;
 return {fontFamily:same('fontFamily'),fontSize:i.block.nativeFontSizePt,bold:same('bold'),italic:same('italic')};
}
function edges(page:OcrPageResult){
 const lanes=measureEdgeSeparatedColumns(page);
 if(!lanes||lanes.before.length!==1||lanes.after.length!==1)return;
 const h=lanes.before[0],f=lanes.after[0];
 if([h,f].some(i=>i.block.source!=='native-pdf'||!textOf(i)||!['paragraph','heading'].includes(i.block.type)))return;
 return {page,lanes,h,f};
}
/** Native Word columns are a projection of shared source geometry, never a
 * second detector or an authored default. Unwitnessed/mixed structures retain
 * the existing editable layout; original page records are never mutated. */
export function projectSourceColumns(pages:readonly OcrPageResult[]):Map<OcrPageResult,SourceColumnPlan>{
 const out=new Map<OcrPageResult,SourceColumnPlan>();
 if(pages.length<2||pages.some((p,i)=>(p.pageIndex??p.pageNumber-1)!==i))return out;
 const witnesses=pages.map(edges);
 if(witnesses.some(w=>!w))return out;
 const valid=witnesses.filter((w):w is NonNullable<typeof w>=>!!w);
 const first=valid[0],header=textOf(first.h),footer=footerKey(first.f,0);
 if(footer===undefined||valid.some(({page,h,f},i)=>page.width!==first.page.width||page.height!==first.page.height||
  textOf(h)!==header||footerKey(f,i)!==footer||Math.abs(h.y-first.h.y)>h.height||Math.abs(f.y-first.f.y)>f.height))return out;
 for(const {page,lanes,h,f} of valid){
  const left=Math.min(...lanes.left.map(i=>i.x)),right=Math.min(...lanes.right.map(i=>i.x));
  const width=Math.max(...lanes.left.map(i=>i.right-left),...lanes.right.map(i=>i.right-right));
  const gap=right-left-width,marginRight=page.width!-right-width;
  const bodyTop=Math.min(...lanes.left.map(i=>i.y),...lanes.right.map(i=>i.y));
  if(![left,right,width,gap,marginRight,bodyTop,page.height].every(Number.isFinite)||width<=0||gap<12||marginRight<0||left<0||
   bodyTop<h.bottom||f.bottom>page.height!||f.y<=Math.max(...lanes.left.map(i=>i.bottom),...lanes.right.map(i=>i.bottom)))return new Map();
  const columns=new Map<string,0|1>();
  for(const i of lanes.left)columns.set(i.block.id,0);
  for(const i of lanes.right)columns.set(i.block.id,1);
  if(columns.size+2!==page.blocks.length||columns.has(h.block.id)||columns.has(f.block.id)||h.block.id===f.block.id)return new Map();
  out.set(page,{ids:new Set([h.block.id,f.block.id]),duplicateIds:new Set(),columns,setup:{
   marginLeft:left,marginRight,marginTop:bodyTop,marginBottom:page.height!-f.y+(f.block.nativeFontSizePt??f.height),
   runningHeader:h.block.text,runningHeaderRule:false,runningHeaderAlignment:'left',
   sourceDocxHeader:{top:h.y,bottom:h.bottom,left:h.x,right:h.right,...styleOf(h)},
   runningFooter:f.block.text,runningFooterAlignment:'center',footerPageNumbers:false,
   sourceDocxFooter:{top:f.y,bottom:f.bottom,...styleOf(f)},sourceDocxColumns:{left,right,width,gap},
  }});
 }
 return out;
}
