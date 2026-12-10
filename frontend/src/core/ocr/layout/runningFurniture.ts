import type {OcrPageResult,OcrAnyBlock} from '../types';
import type {WriterPageSetupV2} from '../../writer-v2/types';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
type Entry={page:OcrPageResult;block:OcrAnyBlock;top:number;left:number;right:number;bottom:number;role:'header'|'footer'};
const norm=(s:string)=>s.replace(/\s+/g,' ').trim();
const pageNumberPattern=/^Page\s+(\d+)\s+of\s+(\d+)$/i;
/** Repeated exact text at a consistent physical edge, across at least three
 * distinct pages, is evidence of running furniture. No deletion from OCR
 * source records: callers consume an export-only projection. */
export function inferRunningFurniture(pages:readonly OcrPageResult[]){
 const groups=new Map<string,Entry[]>();
 const physical=pages.filter(p=>p.geometryProvenance==='pdf-user-space-v2'&&p.viewportTransform&&p.width&&p.height);
 const add=(key:string,e:Entry)=>{const list=groups.get(key)??[];list.push(e);groups.set(key,list);};
 for(const page of physical)for(const block of page.blocks){
  if(block.type!=='paragraph'&&block.type!=='heading'&&block.type!=='caption')continue;
  const text=norm(block.text??'');if(!text||text.length>120)continue;
  const r=projectRectWithAffineTransform(block.rect,page.viewportTransform!);
  if(r.height>page.height!*.06)continue;
  const role=r.y+r.height<=page.height!*.12?'header':r.y>=page.height!*.88?'footer':undefined;if(!role)continue;
  const number=text.match(pageNumberPattern);
  const isNumber=role==='footer'&&number&&Number(number[1])===(page.pageIndex??page.pageNumber-1)+1&&Number(number[2])===pages.length;
  // Partial or reordered conversion must not rewrite original numbering.
  const key=role+':'+(isNumber?'@page-number':text);
  add(key,{page,block,top:r.y/page.height!,bottom:(r.y+r.height)/page.height!,left:r.x/page.width!,right:(r.x+r.width)/page.width!,role});
 }
 const output=new Map<OcrPageResult,{ids:Set<string>;setup:Partial<WriterPageSetupV2>}>();
 const pageCount=new Set(physical.map(p=>p.pageIndex??p.pageNumber-1)).size;
 const groupsAccepted=[...groups].filter(([,g])=>{
  const ids=new Set(g.map(e=>e.page.pageIndex??e.page.pageNumber-1));
  if(ids.size!==g.length||ids.size<3||ids.size*2<pageCount)return false;
  const spread=(n:number[])=>Math.max(...n)-Math.min(...n);
  return spread(g.map(e=>e.top))<=.012&&spread(g.map(e=>e.left))<=.018;
 });
 for(const [key,g] of groupsAccepted){
  const isNumber=key.endsWith(':@page-number');
  for(const e of g){
   const record=output.get(e.page)??{ids:new Set<string>(),setup:{}};
   // Existing Writer supports one running text per edge. Additional
   // unrelated recurring bands remain editable body content.
   const alignment=Math.abs((e.left+e.right)/2-.5)<=.04?'center':e.left>0.5?'right':'left';
   if(isNumber){if(record.setup.footerPageNumbers)continue;record.setup.footerPageNumbers=true;}
   else if(e.role==='header'){if(record.setup.runningHeader)continue;record.setup.runningHeader=e.block.text;record.setup.runningHeaderAlignment=alignment;record.setup.runningHeaderRule=false;}
   else {if(record.setup.runningFooter)continue;record.setup.runningFooter=e.block.text;record.setup.runningFooterAlignment=alignment;}
   record.ids.add(e.block.id);output.set(e.page,record);
  }
 }
 return output;
}
