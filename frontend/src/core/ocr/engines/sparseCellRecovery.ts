import type {TesseractRecognizeData,TesseractTextNode} from './tesseractJsEngine';
import type {CellInkEvidence,CellRect} from '../tables/cellInk';
type Rect={left:number;top:number;width:number;height:number};
const rect=(n:TesseractTextNode):CellRect|undefined=>{const {x0,y0,x1,y1}=n.bbox??{};return typeof x0==='number'&&typeof y0==='number'&&typeof x1==='number'&&typeof y1==='number'&&[x0,y0,x1,y1].every(Number.isFinite)&&x1>x0&&y1>y0?{x:x0,y:y0,width:x1-x0,height:y1-y0}:undefined;};
const overlaps=(a:CellRect,b:CellRect)=>a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y;
const inside=(a:CellRect,b:CellRect)=>a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
export function missingInkCells(evidence:readonly CellInkEvidence[],words:readonly TesseractTextNode[]){
 const positioned=words.filter(w=>w.text?.trim()).map(rect);
 // Unpositioned primary readings cannot be assigned safely to a new cell.
 if(positioned.some(r=>!r))return [];
 return evidence.filter(c=>c.kind==='visible-ink'&&!positioned.some(r=>overlaps(c.box,r!)));
}
/** One sparse regional pass on the enclosing printed table with the most
 * missing visible cells, using the existing optional multi-pass budget. */
export function sparseTableRegion(missing:readonly CellInkEvidence[],regions:readonly CellRect[]):Rect|undefined{
 const candidates=regions.map(r=>({r,count:missing.filter(c=>inside(c.box,r)).length})).filter(v=>v.count>0).sort((a,b)=>b.count-a.count||a.r.y-b.r.y||a.r.x-b.r.x);
 const r=candidates[0]?.r;if(!r)return;
 const left=Math.floor(r.x),top=Math.floor(r.y);return {left,top,width:Math.ceil(r.x+r.width)-left,height:Math.ceil(r.y+r.height)-top};
}
/** Append only previously unrecognized, physically contained ink readings.
 * Primary hierarchy and literals survive; uncertain/overlapping words are
 * not rewritten. Alternate positioned words and symbols remain observed. */
export function appendSparseCellReadings(primary:TesseractRecognizeData,alternate:readonly TesseractTextNode[],missing:readonly CellInkEvidence[],confidence:(words:readonly TesseractTextNode[])=>number):TesseractRecognizeData{
 if(!primary.blocks?.length||primary.words?.length||primary.lines?.length||primary.paragraphs?.length)return primary;
 const candidates=alternate.flatMap(w=>{const b=rect(w);if(!b||!w.text?.trim())return [];const owners=missing.filter(c=>inside(b,c.box));return owners.length===1?[{w,b,owner:owners[0]}]:[];});
 const additions:TesseractTextNode[]=[];
 for(const cell of missing){
  const group=candidates.filter(c=>c.owner===cell).sort((a,b)=>a.b.y-b.b.y||a.b.x-b.b.x);if(!group.length||confidence(group.map(c=>c.w))<60||group.some((a,i)=>group.some((b,j)=>i!==j&&overlaps(a.b,b.b))))continue;
  // One observed baseline band; multi-line ambiguity stays for review.
  if(Math.max(...group.map(c=>c.b.y))>=Math.min(...group.map(c=>c.b.y+c.b.height)))continue;
  group.sort((a,b)=>a.b.x-b.b.x);const words=group.map(c=>c.w),text=words.map(w=>w.text).join(' '),bbox={x0:Math.min(...group.map(c=>c.b.x)),y0:Math.min(...group.map(c=>c.b.y)),x1:Math.max(...group.map(c=>c.b.x+c.b.width)),y1:Math.max(...group.map(c=>c.b.y+c.b.height))};
  const line={text,bbox,confidence:confidence(words),words};additions.push({text,bbox,confidence:line.confidence,paragraphs:[{text,bbox,confidence:line.confidence,lines:[line]}]});
 }
 if(!additions.length)return primary;
 return {...primary,blocks:[...primary.blocks,...additions],text:[primary.text??'',...additions.map(b=>b.text)].filter(Boolean).join('\n')};
}
