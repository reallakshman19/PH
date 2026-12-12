import type {TesseractTextNode} from './tesseractJsEngine';
import type {CellInkEvidence,CellRect} from '../tables/cellInk';
import {selectUnreadCell} from './selectUnreadCell';
import {missingInkCells} from './sparseCellRecovery';
export type CellTarget={cell:CellInkEvidence;rectangle:{left:number;top:number;width:number;height:number};originalText?:string};
export type CropReading={scale:number;pad:number;words:TesseractTextNode[];confidence:number;text:string};
export type NumericCellAlternative={box:CellRect;originalText:string;text:string;observations:{scale:number;confidence:number;dot:CellRect}[]};
const valid=(r:CellRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
const inside=(b:CellRect,a:CellRect)=>b.x>=a.x&&b.y>=a.y&&b.x+b.width<=a.x+a.width&&b.y+b.height<=a.y+a.height;
const overlaps=(a:CellRect,b:CellRect)=>a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y;
const box=(n:TesseractTextNode):CellRect|undefined=>{const {x0,y0,x1,y1}=n.bbox??{};if(typeof x0!=='number'||typeof y0!=='number'||typeof x1!=='number'||typeof y1!=='number')return;const r={x:x0,y:y0,width:x1-x0,height:y1-y0};return valid(r)?r:undefined;};
/** Numeric peers only select a retry; never provide the missing value. */
export function selectNormalizedCellTargets(cells:readonly CellInkEvidence[],words:readonly TesseractTextNode[],regions:readonly CellRect[],tolerance:number,width:number,height:number):CellTarget[]{
 const missing=missingInkCells(cells,words),targets:CellTarget[]=[];
 const first=selectUnreadCell(missing,tolerance,width,height);if(first)targets.push(first);
 const second=selectUnreadCell(missing.filter(c=>c!==first?.cell),tolerance,width,height);if(second)targets.push(second);
 const positioned=words.filter(w=>w.text?.trim()).map(w=>({w,b:box(w)}));if(positioned.some(p=>!p.b))return targets;
 const readings=cells.flatMap(cell=>{if(cell.kind!=='visible-ink'||!valid(cell.box))return [];const members=positioned.filter(p=>overlaps(p.b!,cell.box));return members.length===1&&inside(members[0].b!,cell.box)?[{cell,text:members[0].w.text!.trim()}]:[];});
 for(const r of readings){
  if(!/^\d{2,12}$/u.test(r.text))continue;
  const frames=regions.filter(f=>inside(r.cell.box,f));if(frames.length!==1)continue;
  const peers=readings.filter(p=>p!==r&&inside(p.cell.box,frames[0])&&Math.abs(p.cell.box.x-r.cell.box.x)<.01&&Math.abs(p.cell.box.width-r.cell.box.width)<.01&&/^\d+\.\d+$/u.test(p.text));
  if(peers.length<2)continue;
  const target=selectUnreadCell([r.cell],tolerance,width,height);if(target){targets.push({...target,originalText:r.text});break;}
 }
 return targets;
}
/** Source ink envelope in a rule-excluded cell crop; no thresholding of the
 * bytes passed to recognition, only measurement of the region. */
export function cellInkEnvelope(rgba:Uint8ClampedArray,width:number,height:number,left:number,top:number):CellRect|undefined{
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||rgba.length!==4*width*height||![left,top].every(Number.isFinite))return;
 let x=width,y=height,r=0,b=0;for(let j=0;j<height;j++)for(let i=0;i<width;i++){const k=(j*width+i)*4;if(.299*rgba[k]+.587*rgba[k+1]+.114*rgba[k+2]<150){x=Math.min(x,i);r=Math.max(r,i+1);y=Math.min(y,j);b=Math.max(b,j+1);}}
 return r>x&&b>y?{x:left+x,y:top+y,width:r-x,height:b-y}:undefined;
}
export function normalizedCellScales(height:number){return Number.isFinite(height)&&height>0?[...new Set([24,36,48].map(h=>Math.max(1,Math.min(4,Math.ceil(h/height)))))] : [];}
const normal=(s:string)=>s.replace(/\s+/gu,' ').trim();
function mapped(n:TesseractTextNode,crop:CellRect,r:CropReading,cell:CellRect):TesseractTextNode|undefined{
 const b=box(n);if(!b||!Number.isFinite(r.scale)||r.scale<=0||!Number.isFinite(r.pad)||r.pad<0)return;
 const p={x:crop.x+(b.x-r.pad)/r.scale,y:crop.y+(b.y-r.pad)/r.scale,width:b.width/r.scale,height:b.height/r.scale};if(!inside(p,cell))return;
 const symbols=n.symbols?.map(s=>mapped(s,crop,r,cell));if(symbols?.some(s=>!s))return;
 return {...n,bbox:{x0:p.x,y0:p.y,x1:p.x+p.width,y1:p.y+p.height},...(symbols?{symbols:symbols as TesseractTextNode[]}:{})};
}
/** Two distinct normalized preparations must agree on the complete literal;
 * all returned positions are inverse-mapped to the original OCR pixel plane. */
export function resolveNormalizedCell(target:CellTarget,crop:CellRect,reads:readonly CropReading[],dotInk?:(box:CellRect)=>boolean):{words?:TesseractTextNode[];alternative?:NumericCellAlternative}{
 if(!valid(crop)||!inside(crop,target.cell.box))return {};
 const candidates=reads.flatMap(r=>{
  const text=normal(r.text);if(!text||!Number.isFinite(r.confidence)||r.confidence<60||r.confidence>100||!r.words.length||normal(r.words.map(w=>w.text??'').join(' '))!==text)return [];
  const words=r.words.map(w=>mapped(w,crop,r,target.cell.box));if(words.some(w=>!w))return [];
  return [{r,text,words:words as TesseractTextNode[]}];
 });
 const agreed=candidates.filter(c=>candidates.some(d=>d.r.scale!==c.r.scale&&d.text===c.text));
 if(!agreed.length||new Set(agreed.map(c=>c.text)).size!==1)return {};
 const best=agreed.slice().sort((a,b)=>b.r.confidence-a.r.confidence)[0];
 if(!target.originalText)return /^[+−-]?\d+(?:\.\d+)?$/u.test(best.text)?{words:best.words}:{};
 // Only insertion of an observed decimal separator into the same digits.
 // Both agreeing readings must have a positioned dot over actual dark ink.
 if(!/^\d+\.\d+$/u.test(best.text)||best.text.replace('.','')!==target.originalText||!dotInk)return {};
 const observations=agreed.flatMap(c=>{if(c.words.length!==1)return [];const symbols=c.words[0].symbols??[];if(symbols.map(s=>s.text).join('')!==c.text)return [];const dots=symbols.filter(s=>s.text==='.'),dot=dots.length===1?box(dots[0]):undefined;if(!dot||!dotInk(dot))return [];return [{scale:c.r.scale,confidence:c.r.confidence,dot}];});
 if(new Set(observations.map(o=>o.scale)).size<2||!observations.every(o=>observations.every(q=>overlaps(o.dot,q.dot))))return {};
 return {alternative:{box:{...target.cell.box},originalText:target.originalText,text:best.text,observations}};
}
/** Persist only well-formed, physically owned numeric alternatives. Stored
 * observations are audit metadata; they never reapply an old correction. */
export function cloneNumericCellAlternative(value:unknown):NumericCellAlternative|undefined{
 const v=value as NumericCellAlternative;if(!v||!v.box||!valid(v.box)||v.box.x<0||v.box.y<0||typeof v.originalText!=='string'||typeof v.text!=='string'||!/^\d{2,12}$/u.test(v.originalText)||!/^\d+\.\d+$/u.test(v.text)||v.text.replace('.','')!==v.originalText||!Array.isArray(v.observations)||v.observations.length<2||v.observations.length>3)return;
 if(v.observations.some(o=>!o||!Number.isInteger(o.scale)||o.scale<1||o.scale>4||!Number.isFinite(o.confidence)||o.confidence<60||o.confidence>100||!o.dot||!valid(o.dot)||!inside(o.dot,v.box))||new Set(v.observations.map(o=>o.scale)).size!==v.observations.length||!v.observations.every(o=>v.observations.every(q=>overlaps(o.dot,q.dot))))return;
 return {box:{...v.box},originalText:v.originalText,text:v.text,observations:v.observations.map(o=>({...o,dot:{...o.dot}}))};
}
