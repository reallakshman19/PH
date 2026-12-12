import type {OcrPageResult,OcrAnyBlock} from '../types';
import {measureRasterRegions} from './rasterRegionModel';
import {createRasterTypographyEvidence} from './rasterTypographyEvidence';
const normal=(s:string)=>s.replace(/\s+/gu,' ').trim();
/** A numbered title needs both literal and physical paragraph evidence.
 * Keep OCR mistakes verbatim; never derive the missing number from sequence. */
export function projectRasterHeadings(page:OcrPageResult):OcrPageResult{
 const regions=measureRasterRegions(page);if(!regions)return page;
 const measure=createRasterTypographyEvidence(page);
 const items=page.blocks.map(b=>({b,r:regions.display(b.rect)}));
 const byId=new Map(items.map(i=>[i.b.id,i]));
 if(byId.size!==items.length)return page;
 let changed=false;
 const blocks=page.blocks.map((b):OcrAnyBlock=>{
  if(b.type!=='paragraph'||b.source==='native-pdf'||b.lineIds?.length!==1)return b;
  const literal=normal(b.text??''),match=/^(\d+(?:\.\d+)+)\s+(\p{Lu}[^.!?;:]{2,100})$/u.exec(literal);
  if(!match||match[2].split(/\s+/u).length<2||match[2].split(/\s+/u).length>14)return b;
  const e=measure(b).rasterText;if(!e||e.lines.length!==1)return b;
  const r=byId.get(b.id)!.r,lane=regions.lane(r);if(lane===undefined)return b;
  // A standalone decimal value, review question or table row is not a title.
  // Require a following independently owned wrapped body in the same lane.
  const next=items.filter(i=>i.b.id!==b.id&&regions.lane(i.r)===lane&&i.r.y>=r.y+r.height-.1).sort((a,c)=>a.r.y-c.r.y)[0];
  if(!next||next.b.type!=='paragraph'||(next.b.lineIds?.length??0)<2||next.r.y-r.y-r.height>2*r.height||Math.abs(next.r.x-r.x)>r.height||next.r.width<r.width*.75)return b;
  if(page.sourceImageRegions?.some(a=>{const s=regions.display(a);return r.x<s.x+s.width&&r.x+r.width>s.x&&r.y<s.y+s.height&&r.y+r.height>s.y;}))return b;
  changed=true;return {...b,type:'heading',headingLevel:Math.min(6,match[1].split('.').length) as 2|3|4|5|6};
 });
 return changed?{...page,blocks}:page;
}
