import type { OcrPageResult, PdfRect } from '../types';
import { resolveOcrSourcePageIndex } from '../ocrPageSourceIndex';

export interface AlternateOcrLine {id:string;text:string;bbox:PdfRect}
export interface OcrLineReadingPair {primary:AlternateOcrLine;alternate:AlternateOcrLine;agrees:boolean}
export interface OcrLineComparison {pairs:OcrLineReadingPair[];unmatchedPrimary:number;unmatchedAlternate:number}
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
const contains=(a:PdfRect,b:PdfRect)=>b.x>=a.x&&b.y>=a.y&&b.x+b.width<=a.x+a.width&&b.y+b.height<=a.y+a.height;
const reading=(s:string)=>s.normalize('NFC').replace(/\s+/gu,' ').trim();
function sameLine(a:PdfRect,b:PdfRect){
 const width=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x));
 const height=Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
 // Require reciprocal horizontal and vertical overlap. A partial word or
 // a merged line spanning two independent lanes is not an equal reading.
 return width>=.6*Math.max(a.width,b.width)&&height>=.6*Math.max(a.height,b.height);
}
/** Review only: mutual unique line ownership in measured PDF user space.
 * Never equate superscripts, case, signs, leading zeros or different
 * punctuation. Recognition confidence cannot establish source authority. */
export function compareOcrLineReadings(primary:OcrPageResult|undefined,pageIndex:number,alternate:readonly AlternateOcrLine[],region?:PdfRect):OcrLineComparison|undefined{
 if(primary?.geometryProvenance!=='pdf-user-space-v2'||resolveOcrSourcePageIndex(primary,-1)!==pageIndex)return;
 if(region&&!valid(region))return;
 const a=(primary.lines??[]).filter(l=>l.source!=='native-pdf'&&valid(l.bbox)&&(!region||contains(region,l.bbox))&&!!reading(l.text));
 const b=alternate.filter(l=>valid(l.bbox)&&(!region||contains(region,l.bbox))&&!!reading(l.text));
 const byPrimary=new Map<number,number[]>(),byAlternate=new Map<number,number[]>();
 // Sort by vertical coordinate, with a moving interval frontier. Dense
 // sheets avoid comparing every unrelated line, and source IDs are untouched.
 const ordered=b.map((line,index)=>({line,index})).sort((x,y)=>x.line.bbox.y-y.line.bbox.y);
 for(const [i,line] of a.entries()){
  const r=line.bbox;
  for(const {line:other,index:j} of ordered){
   if(other.bbox.y>=r.y+r.height)break;
   if(other.bbox.y+other.bbox.height<=r.y||!sameLine(r,other.bbox))continue;
   const p=byPrimary.get(i)??[];p.push(j);byPrimary.set(i,p);
   const q=byAlternate.get(j)??[];q.push(i);byAlternate.set(j,q);
  }
 }
 const pairs:OcrLineReadingPair[]=[];
 for(const [i,matches] of byPrimary){
  if(matches.length!==1||byAlternate.get(matches[0])?.length!==1)continue;
  const x=a[i],y=b[matches[0]];
  pairs.push({primary:{id:x.id,text:x.text,bbox:{...x.bbox}},alternate:{id:y.id,text:y.text,bbox:{...y.bbox}},agrees:reading(x.text)===reading(y.text)});
 }
 return {pairs,unmatchedPrimary:a.length-pairs.length,unmatchedAlternate:b.length-pairs.length};
}
