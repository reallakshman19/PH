import type { OcrPageResult, PdfRect } from '../types';
import { resolveOcrSourcePageIndex } from '../ocrPageSourceIndex';

export interface AlternateOcrLine {id:string;text:string;bbox:PdfRect}
export interface OcrLineReadingPair {primary:AlternateOcrLine;alternate:AlternateOcrLine;agrees:boolean}
export interface OcrLineComparison {pairs:OcrLineReadingPair[];unmatchedPrimary:number;unmatchedAlternate:number}
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
const contains=(a:PdfRect,b:PdfRect)=>b.x>=a.x&&b.y>=a.y&&b.x+b.width<=a.x+a.width&&b.y+b.height<=a.y+a.height;
const reading=(s:string)=>s.normalize('NFC').replace(/\s+/gu,' ').trim();
function sameLine(a:PdfRect,b:PdfRect){
 // The primary line supplies the longitudinal axis; detector padding is
 // allowed only transverse to it. Rotate both boxes into that same frame.
 if(a.height>a.width){
  const transpose=(r:PdfRect):PdfRect=>({x:r.y,y:r.x,width:r.height,height:r.width});
  a=transpose(a);b=transpose(b);
 }
 const width=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x));
 const height=Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
 // Detection boxes can include a larger vertical margin than ink boxes.
 // Compare reciprocal horizontal coverage, centered vertical containment
 // and bounded scale difference. Mutual uniqueness rejects neighboring
 // or multi-line detection claims instead of choosing by confidence.
 const maxH=Math.max(a.height,b.height),minH=Math.min(a.height,b.height);
 const centerDistance=Math.abs(a.y+a.height/2-b.y-b.height/2);
 return width>=.6*Math.max(a.width,b.width)&&height>=.8*minH&&minH*3>=maxH&&centerDistance<=.3*maxH;
}
/** Review only: mutual unique line ownership in measured PDF user space.
 * Never equate superscripts, case, signs, leading zeros or different
 * punctuation. Recognition confidence cannot establish source authority. */
export function compareOcrLineReadings(primary:OcrPageResult|undefined,pageIndex:number,alternate:readonly AlternateOcrLine[],region?:PdfRect,includeNative=false):OcrLineComparison|undefined{
 if(primary?.geometryProvenance!=='pdf-user-space-v2'||resolveOcrSourcePageIndex(primary,-1)!==pageIndex)return;
 if(region&&!valid(region))return;
 const a=(primary.lines??[]).filter(l=>(includeNative||l.source!=='native-pdf')&&valid(l.bbox)&&(!region||contains(region,l.bbox))&&!!reading(l.text));
 const b=alternate.filter(l=>valid(l.bbox)&&(!region||contains(region,l.bbox))&&!!reading(l.text));
 const byPrimary=new Map<number,number[]>(),byAlternate=new Map<number,number[]>();
 // Sort by vertical coordinate, with a moving interval frontier. Dense
 // sheets avoid comparing every unrelated line, and source IDs are untouched.
 const ordered=b.map((line,index)=>({line,index})).sort((x,y)=>x.line.bbox.y-y.line.bbox.y);
 const primaryOrder=a.map((line,index)=>({line,index})).sort((x,y)=>x.line.bbox.y-y.line.bbox.y);
 const active=new Map<number,AlternateOcrLine>();let cursor=0;
 for(const {line,index:i} of primaryOrder){
  const r=line.bbox;
  while(cursor<ordered.length&&ordered[cursor].line.bbox.y<r.y+r.height){
   const next=ordered[cursor++];active.set(next.index,next.line);
  }
  for(const [j,other] of active){
   if(other.bbox.y+other.bbox.height<=r.y){active.delete(j);continue;}
   if(other.bbox.y>=r.y+r.height||!sameLine(r,other.bbox))continue;
   const p=byPrimary.get(i)??[];p.push(j);byPrimary.set(i,p);
   const q=byAlternate.get(j)??[];q.push(i);byAlternate.set(j,q);
  }
 }
 const pairs:OcrLineReadingPair[]=[];
 for(const [i,matches] of [...byPrimary].sort((x,y)=>x[0]-y[0])){
  if(matches.length!==1||byAlternate.get(matches[0])?.length!==1)continue;
  const x=a[i],y=b[matches[0]];
  pairs.push({primary:{id:x.id,text:x.text,bbox:{...x.bbox}},alternate:{id:y.id,text:y.text,bbox:{...y.bbox}},agrees:reading(x.text)===reading(y.text)});
 }
 return {pairs,unmatchedPrimary:a.length-pairs.length,unmatchedAlternate:b.length-pairs.length};
}
