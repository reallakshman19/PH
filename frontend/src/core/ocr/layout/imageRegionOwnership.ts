import type {OcrAnyBlock,OcrPageResult,PdfRect} from '../types';
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
const contains=(a:PdfRect,b:PdfRect)=>b.x>=a.x&&b.y>=a.y&&b.x+b.width<=a.x+a.width&&b.y+b.height<=a.y+a.height;
/** A physical image owner is not a semantic logo claim. Only unique full
 * containment qualifies; crossing or overlapping regions retain both readings. */
export function assignImageRegionOwners(blocks:OcrAnyBlock[],regions:readonly PdfRect[]):OcrAnyBlock[]{
 return blocks.map(block=>{
  if(block.source==='native-pdf'||block.type==='table'||block.type==='equation'||!valid(block.rect))return block;
  const owners=regions.flatMap((region,i)=>valid(region)&&contains(region,block.rect)?[i]:[]);
  return owners.length===1?{...block,sourceImageOrdinal:owners[0]}:block;
 });
}
export function imageOwnedTextForLayout(page:OcrPageResult,successfulOrdinals:ReadonlySet<number>){
 // Do not discard the only editable reading of a scanned page. This
 // projection applies only to a mixed page with independent native text.
 if(page.pageType!=='mixed'||!page.blocks.some(b=>b.source==='native-pdf'))return new Set<string>();
 const regions=page.sourceImageRegions??[];
 return new Set(page.blocks.filter(b=>{
  const ordinal=b.sourceImageOrdinal;
  if(b.source==='native-pdf'||b.type==='table'||b.type==='equation'||b.type==='figure'||ordinal===undefined||!successfulOrdinals.has(ordinal)||!valid(b.rect))return false;
  const owners=regions.flatMap((r,i)=>valid(r)&&contains(r,b.rect)?[i]:[]);
  return owners.length===1&&owners[0]===ordinal;
 }).map(b=>b.id));
}
