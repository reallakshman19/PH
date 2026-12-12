import type {OcrAnyBlock,OcrPageResult,OcrTableBlock,PdfRect} from '../types';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';

const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
const inside=(a:PdfRect,b:PdfRect)=>b.x>=a.x-.1&&b.y>=a.y-.1&&b.x+b.width<=a.x+a.width+.1&&b.y+b.height<=a.y+a.height+.1;
const union=(rs:PdfRect[]):PdfRect=>{const x=Math.min(...rs.map(r=>r.x)),y=Math.min(...rs.map(r=>r.y));return {x,y,width:Math.max(...rs.map(r=>r.x+r.width))-x,height:Math.max(...rs.map(r=>r.y+r.height))-y};};
/** Infer the persistent gutter from independent, wrapped source lines before
 * semantic blocks claim words. The existing XY-cut handles other layouts. */
export function measureRasterRegions(page:OcrPageResult){
 const {width:w,height:h,viewportTransform:t}=page;
 if(page.pageType!=='scanned'||page.geometryProvenance!=='pdf-user-space-v2'||!t||!w||!h)return;
 const display=(r:PdfRect)=>projectRectWithAffineTransform(r,t);
 const words=new Map((page.words??[]).map(v=>[v.id,v]));
 const tables=page.blocks.filter(b=>b.type==='table'&&b.source==='ocr-straight-rules').map(b=>display(b.rect));
 const candidates=(page.lines??[]).flatMap(l=>{
  const r=display(l.bbox);if(!valid(r)||!l.blockId||l.wordIds.length<5||new Set(l.wordIds).size!==l.wordIds.length||l.wordIds.some(id=>!words.has(id))||r.width<w*.19||r.width>w*.48||r.y<h*.08||r.y>h*.88||tables.some(b=>inside(b,r)))return [];
  return [{l,r}];
 }).sort((a,b)=>a.r.x-b.r.x||a.r.y-b.r.y);
 let split=0,gap=0;for(let i=1;i<candidates.length;i++){const d=candidates[i].r.x-candidates[i-1].r.x;if(d>gap){gap=d;split=i;}}
 const groups=[candidates.slice(0,split),candidates.slice(split)];
 if(groups.some(g=>g.length<6||new Set(g.map(a=>a.l.blockId)).size<2))return;
 const [left,right]=groups,lo=Math.max(...left.map(a=>a.r.x+a.r.width)),hi=Math.min(...right.map(a=>a.r.x));
 if(hi-lo<12||Math.min(...right.map(a=>a.r.x))-Math.min(...left.map(a=>a.r.x))<w*.25)return;
 const top=Math.max(...groups.map(g=>Math.min(...g.map(a=>a.r.y)))),bottom=Math.min(...groups.map(g=>Math.max(...g.map(a=>a.r.y+a.r.height))));
 if(bottom-top<h*.2)return;
 // Positive paragraph continuation on both sides, not a grid of labels.
 const wraps=(g:typeof left)=>g.some(a=>g.some(b=>a.l.blockId===b.l.blockId&&b.r.y>a.r.y&&b.r.y-a.r.y<3*a.r.height&&!/[.!?:;]\s*$/u.test(a.l.text)&&/^\s*\p{Ll}/u.test(b.l.text)));
 if(!groups.every(wraps))return;
 const cut=(lo+hi)/2;
 const lane=(r:PdfRect):0|1|undefined=>r.x+r.width<=cut+.1?0:r.x>=cut-.1?1:r.x+r.width<=hi+.1&&r.x<lo?0:r.x>=lo-.1&&r.x+r.width>hi?1:undefined;
 const conflict=(table:OcrTableBlock)=>{
  if(table.source==='ocr-straight-rules'||table.source==='native-pdf'||lane(display(table.rect))!==undefined)return false;
  const ids=new Set(table.wordIds??[]);
  const full=(g:typeof left)=>g.filter(a=>a.l.wordIds.every(id=>ids.has(id)));
  if(groups.every(g=>full(g).length>=2))return true;
  // A running paragraph can be aligned with diagram labels or captions in
  // the opposite lane. A whitespace table must not claim those unrelated
  // rows. Require a measured page gutter, complete source-line ownership
  // in one cell per row, and a positive wrapped continuation.
  if(table.rows.length<2||table.rows.some(row=>row.cells.length!==2))return false;
  const occurrences=new Map<string,number>();
  for(const row of table.rows)for(const cell of row.cells)for(const id of cell.wordIds??[])occurrences.set(id,(occurrences.get(id)??0)+1);
  if([...ids].some(id=>occurrences.get(id)!==1))return false;
  for(const [column,g] of groups.entries()){
   const owned=full(g).sort((a,b)=>a.r.y-b.r.y);
   for(let i=1;i<owned.length;i++){
    const a=owned[i-1],b=owned[i];
    if(a.l.blockId!==b.l.blockId||b.r.y-a.r.y>=3*a.r.height||/[.!?:;]\s*$/u.test(a.l.text)||!/^\s*\p{Ll}/u.test(b.l.text))continue;
    const rowFor=(line:typeof a.l)=>table.rows.findIndex(row=>{
     const cell=row.cells[column],wi=cell.wordIds??[];
     return wi.length===line.wordIds.length&&wi.every((id,j)=>id===line.wordIds[j]);
    });
    const ra=rowFor(a.l),rb=rowFor(b.l);
    if(ra>=0&&rb===ra+1&&table.rows.some(row=>(row.cells[1-column].wordIds??[]).some(id=>words.get(id)?.blockId!==a.l.blockId)))return true;
   }
  }
  return false;
 };
 return {display,lane,conflict,lo,hi};
}
/** Reconcile older OCR archives at projection time: only a witnessed competing
 * prose table may relinquish ownership. Every claimed word is returned to its
 * original recognition line and paragraph; no new reading is invented. */
export function reconcileRasterProse(page:OcrPageResult):OcrPageResult{
 const model=measureRasterRegions(page);if(!model)return page;
 const words=new Map((page.words??[]).map(w=>[w.id,w])),lines=page.lines??[],used=new Set(page.blocks.map(b=>b.id));
 let changed=false;const blocks=page.blocks.flatMap(b=>{
  if(b.type!=='table'||!model.conflict(b as OcrTableBlock))return [b];
  const ids=b.wordIds??[],claimed=new Set(ids);if(!ids.length||claimed.size!==ids.length)return [b];
  const owned=new Set<string>(),parts=new Map<string,{ids:string[];lineIds:string[];boxes:PdfRect[];texts:string[]}>();
  for(const l of lines){const selected=l.wordIds.filter(id=>claimed.has(id));if(!selected.length)continue;
   if(selected.some(id=>owned.has(id)||!words.has(id)))return [b];
   selected.forEach(id=>owned.add(id));const key=l.blockId??l.id;
   const part=parts.get(key)??{ids:[],lineIds:[],boxes:[],texts:[]};
   part.ids.push(...selected);part.boxes.push(...selected.map(id=>words.get(id)!.bbox));part.texts.push(selected.length===l.wordIds.length?l.text:selected.map(id=>words.get(id)!.text).join(' '));
   if(selected.length===l.wordIds.length)part.lineIds.push(l.id);parts.set(key,part);
  }
  if(owned.size!==claimed.size)return [b];
  const restored=[...parts.values()].map((p,i):OcrAnyBlock=>{const rect=union(p.boxes);return {id:b.id+':prose:'+i,type:'paragraph',rect,bbox:rect,text:p.texts.join(' '),wordIds:p.ids,lineIds:p.lineIds,pageIndex:page.pageIndex};});
  if(restored.some(p=>used.has(p.id)))return [b];changed=true;return restored;
 });
 return changed?{...page,blocks,structureReadingOrder:false}:page;
}
/** A page-wide physical plan is possible only when all body objects fit the
 * measured lanes; isolated short edge lines retain their own reading text. */
export function rasterBodyPlan(page:OcrPageResult){
 const model=measureRasterRegions(page);if(!model||!page.width||!page.height)return;
 const items=page.blocks.map(b=>({b,r:model.display(b.rect)}));if(items.some(i=>!valid(i.r)))return;
 const broad=items.filter(i=>i.r.height>0&&i.r.width>page.width!*.19&&i.r.y>page.height!*.08&&i.r.y<page.height!*.88&&model.lane(i.r)!==undefined);
 if(!broad.length)return;
 const bodyTop=Math.min(...broad.map(i=>i.r.y)),bodyBottom=Math.max(...broad.map(i=>i.r.y+i.r.height));
 const header=items.filter(i=>i.r.y+i.r.height<bodyTop-8&&i.r.y<page.height!*.08&&i.r.height<page.height!*.035);
 const footer=items.filter(i=>i.r.y>bodyBottom+8&&i.r.y>page.height!*.88&&i.r.height<page.height!*.035);
 const edge=new Set([...header,...footer]),body=items.filter(i=>!edge.has(i));
 if(body.some(i=>model.lane(i.r)===undefined))return;
 const left=body.filter(i=>model.lane(i.r)===0),right=body.filter(i=>model.lane(i.r)===1);
 if(!left.length||!right.length)return;
 const order=(a:typeof items)=>a.slice().sort((x,y)=>x.r.y-y.r.y||x.r.x-y.r.x||x.b.id.localeCompare(y.b.id));
 const x0=Math.min(...left.map(i=>i.r.x)),x1=Math.min(...right.map(i=>i.r.x)),width=Math.max(...left.map(i=>i.r.x+i.r.width-x0)),rightWidth=Math.max(...right.map(i=>i.r.x+i.r.width-x1)),gap=x1-x0-width;
 if(gap<0||x1+rightWidth>page.width+.1)return;
 const columns=new Map<string,0|1>();for(const i of left)columns.set(i.b.id,0);for(const i of right)columns.set(i.b.id,1);
 return {header:order(header),footer:order(footer),left:order(left),right:order(right),columns,x0,x1,width,rightWidth,gap,top:Math.min(...body.map(i=>i.r.y)),bottom:Math.max(...body.map(i=>i.r.y+i.r.height))};
}
/** Output-only ownership of compact diagram labels in a successfully cropped
 * scan figure. Retain the complete OCR page/word evidence for review. Never
 * omit captions, tables, long prose or crossing/multiply owned readings. */
export function rasterFigureLabelOwners(page:OcrPageResult,successful:ReadonlySet<number>){
 const result=new Set<string>();if(page.pageType!=='scanned')return result;
 const words=new Map((page.words??[]).map(w=>[w.id,w])),regions=page.sourceImageRegions??[];
 const claims=new Map<string,number>();for(const b of page.blocks)for(const id of new Set(b.wordIds??[]))claims.set(id,(claims.get(id)??0)+1);
 for(const b of page.blocks){
  if(b.source==='native-pdf'||!['paragraph','equation'].includes(b.type)||!b.wordIds?.length||b.wordIds.length>5||(b.lineIds?.length??0)>2||/^\s*(?:fig(?:ure)?|table)\.?\s*\d/iu.test(b.text??'')||/[.!?]\s*$/u.test(b.text??''))continue;
  const ws=b.wordIds.map(id=>words.get(id));if(ws.some((w,i)=>!w||claims.get(b.wordIds![i])!==1||!valid(w.bbox)))continue;
  const owners=regions.flatMap((r,i)=>valid(r)&&inside(r,b.rect)&&ws.every(w=>inside(r,w!.bbox))?[i]:[]);
  if(owners.length===1&&successful.has(owners[0]))result.add(b.id);
 }
 return result;
}
