import type { OcrTableBlock, OcrWord, PdfRect, OcrAffineTransform } from '../types';
import { projectRectWithAffineTransform } from '../ocrViewportGeometry';
import { RowPitchMedian } from './rowPitchMedian';
import { invertAffineMatrix } from '../../cad-geometry/matrix';

interface Input {
 words: readonly OcrWord[];
 pageIndex: number;
 coordinateOrigin?: 'top-left' | 'bottom-left';
 viewportTransform?: OcrAffineTransform;
 minRows?: number;
 minGutterWidth?: number;
}
type Item = {word:OcrWord; box:PdfRect};
type Pair = {left:Item[];right:Item[];l:PdfRect;r:PdfRect;y:number;height:number;delimiter?:Item;lastY?:number};
const right=(b:PdfRect)=>b.x+b.width;
const bottom=(b:PdfRect)=>b.y+b.height;
const center=(b:PdfRect)=>b.x+b.width/2;
const mid=(b:PdfRect)=>b.y+b.height/2;
const median=(v:number[])=>{const a=v.slice().sort((x,y)=>x-y);return a[Math.floor(a.length/2)]??0;};
const union=(boxes:readonly PdfRect[]):PdfRect=>{
 const x=Math.min(...boxes.map(b=>b.x)),y=Math.min(...boxes.map(b=>b.y));
 return {x,y,width:Math.max(...boxes.map(right))-x,height:Math.max(...boxes.map(bottom))-y};
};
const text=(items:Item[])=>items.map(i=>i.word.text.trim()).join(' ').trim();
const valid=(b:PdfRect)=>[b.x,b.y,b.width,b.height].every(Number.isFinite)&&b.width>0&&b.height>0;

/** Relationships are inferred before XY-cut. Uses physical word/run evidence
 * rather than a heading vocabulary, a numeric-only predicate or a second OCR.
 * A stable short-key lane and consistently paired value lane distinguish
 * key/value schedules from independent prose columns. Uncertain regions stay
 * in the established recognition path. All coordinates return to source space. */
export function recoverPairedRowTables(input:Input):OcrTableBlock[]{
 const inverse=input.viewportTransform?invertAffineMatrix([...input.viewportTransform]):undefined;
 if(input.viewportTransform&&!inverse)return [];
 const display=(b:PdfRect):PdfRect=>input.viewportTransform?projectRectWithAffineTransform(b,input.viewportTransform):
  input.coordinateOrigin==='top-left'?b:{...b,y:-bottom(b)};
 const restore=(b:PdfRect):PdfRect=>inverse?projectRectWithAffineTransform(b,inverse):
  input.coordinateOrigin==='top-left'?b:{...b,y:-bottom(b)};
 const items=input.words.filter(w=>w.pageIndex===input.pageIndex&&w.text.trim()&&valid(w.bbox)).map(word=>({word,box:display(word.bbox)}))
  .filter(i=>valid(i.box)).sort((a,b)=>mid(a.box)-mid(b.box)||a.box.x-b.box.x||a.word.id.localeCompare(b.word.id));
 const rows:Item[][]=[];
 for(const item of items){
  const last=rows.at(-1),anchor=last?.[0];
  if(last&&anchor&&Math.abs(mid(item.box)-mid(anchor.box))<=.35*Math.min(item.box.height,anchor.box.height))last.push(item);
  else rows.push([item]);
 }
 const pairs=rows.map(row=>asPair(row,input.minGutterWidth));
 const nextPairIndex=new Int32Array(rows.length);let following=rows.length;
 for(let i=rows.length-1;i>=0;i--){nextPairIndex[i]=following;if(pairs[i])following=i;}
 const bands:Pair[][]=[];let band:Pair[]=[];let pitches=new RowPitchMedian();
 const flush=()=>{if(band.length)bands.push(band);band=[];pitches=new RowPitchMedian();};
 for(let i=0;i<rows.length;i++){
  const pair=pairs[i];
  if(!pair){
   const previous=band.at(-1);
   const nextIndex=nextPairIndex[i],next=pairs[nextIndex];
   // Validate a complete continuation interval before claiming any line.
   // Unowned prose outside that interval stays in the existing layout path.
   if(previous&&next&&attachContinuation(previous,rows.slice(i,nextIndex),next)){i=nextIndex-1;continue;}
   flush();i=nextIndex-1;continue;
  }
  const prev=band.at(-1);
  if(prev){
   const pitch=pair.y-(prev.lastY??prev.y),h=median([pair.height,prev.height]);
   const historical=pitches.size?pitches.value:pitch;
   if(pitch<.65*h||pitch>3.2*h||pitch<.65*historical||pitch>1.5*historical)flush();
   else pitches.add(pitch);
  }
  band.push(pair);
 }
 flush();
 const tables:OcrTableBlock[]=[];
 for(const group of bands){
  const explicit=group.every(pair=>!!pair.delimiter);
  // A repeated aligned physical separator is additional evidence, unlike
  // two unrelated short text columns. Keep the caller's explicit row limit.
  if(group.length<Math.max(explicit?2:3,input.minRows??(explicit?2:3)))continue;
  const h=median(group.map(p=>p.height));
  const aligned=(lane:PdfRect[],factor:number)=>[ (b:PdfRect)=>b.x,center,right ].some(anchor=>{
   const values=lane.map(anchor),m=median(values);
   return values.every(x=>Math.abs(x-m)<=factor*h);
  });
  if(!aligned(group.map(p=>p.l),.6)||!aligned(group.map(p=>p.r),1.1))continue;
  // A gutter must be witnessed across the entire band, not independently guessed per row.
  const lEnd=Math.max(...group.map(p=>right(p.l))),rStart=Math.min(...group.map(p=>p.r.x));
  if(rStart-lEnd<Math.max(input.minGutterWidth??0,1.5*h))continue;
  // Do not supersede the established caption-led numeric matrix recognizer.
  const numeric=(s:string)=>/^[+−-]?\d+(?:[.,]\d+)?(?:\s*[%°])?$/u.test(s.trim());
  if(!explicit&&group.filter(p=>numeric(text(p.right))).length*2>=group.length)continue;
  const delimiterRows=group.filter(p=>p.delimiter);
  // A separator lane is physical evidence only when consistently aligned.
  if(delimiterRows.length&&(delimiterRows.length!==group.length||!aligned(delimiterRows.map(p=>p.delimiter!.box),.5)))continue;
  const keys=group.map(p=>text(p.left).toLocaleLowerCase());
  if(!explicit&&new Set(keys).size!==keys.length)continue;
  // At least two thirds of the rows must exhibit asymmetry or an explicit
  // key marker; symmetric short text columns alone are insufficient.
  if(group.filter(p=>text(p.right).length>=1.6*text(p.left).length||!!p.delimiter||/[:=]$/.test(text(p.left))).length*3<group.length*2)continue;
  const words=group.flatMap(p=>[...p.left,...(p.delimiter?[p.delimiter]:[]),...p.right]).map(i=>i.word);
  if(new Set(words.map(w=>w.id)).size!==words.length)continue;
  const delimiterEnd=delimiterRows.length?Math.max(...delimiterRows.map(p=>right(p.delimiter!.box))):lEnd;
  const edge=(Math.max(lEnd,delimiterEnd)+rStart)/2,outer=union(group.flatMap(p=>[p.l,p.r]));
  const id='paired-rows-'+input.pageIndex+'-'+words[0].id;
  const native=words.every(w=>w.source==='native-pdf');
  const rows=group.map((p,i)=>{
   // Midpoint boundaries retain measured row pitch and shared column edges.
   const top=i===0?outer.y:(bottom(group[i-1].l)>bottom(group[i-1].r)?bottom(group[i-1].l):bottom(group[i-1].r));
   const here=Math.min(p.l.y,p.r.y),start=i===0?outer.y:(top+here)/2;
   const end=i===group.length-1?bottom(outer):(Math.max(bottom(p.l),bottom(p.r))+Math.min(group[i+1].l.y,group[i+1].r.y))/2;
   return {id:id+':r'+i,cells:[[...p.left,...(p.delimiter?[p.delimiter]:[])],p.right].map((cell,j)=>{
    const x=j===0?outer.x:edge,x2=j===0?edge:right(outer);
    return {id:id+':r'+i+':c'+j,text:text(cell),confidence:Math.min(...cell.map(i=>i.word.confidence)),
     bbox:restore({x,y:start,width:x2-x,height:end-start}),rowSpan:1,colSpan:1,
     wordIds:cell.map(i=>i.word.id),...(native?{sourceRunIds:cell.map(i=>i.word.id)}:{})};
   })};
  });
  const rect=restore(outer);
  tables.push({id,pageIndex:input.pageIndex,type:'table',rect,bbox:rect,wordIds:words.map(w=>w.id),rows,
   confidence:Math.min(...words.map(w=>w.confidence)),text:rows.map(r=>r.cells.map(c=>c.text).join('\t')).join('\n'),
   ...(native?{source:'native-pdf'}:{}),verificationStatus:'draft',
   readingWarnings:['Paired borderless rows inferred from repeated source alignment and compact key/value evidence.']});
 }
 return tables;
}

function asPair(row:Item[],minGutter?:number):Pair|undefined{
 if(row.length<2)return;
 const sorted=row.slice().sort((a,b)=>a.box.x-b.box.x||a.word.id.localeCompare(b.word.id));
 const h=median(sorted.map(i=>i.box.height));
 const markers=sorted.filter((i,index)=>index>0&&index<sorted.length-1&&/^[:=]$/.test(i.word.text.trim()));
 const delimiter=markers.length===1?markers[0]:undefined;
 const candidates=delimiter?sorted.filter(i=>i!==delimiter):sorted;
 const gaps=candidates.slice(1).map((i,j)=>({index:j+1,gap:i.box.x-right(candidates[j].box)})).sort((a,b)=>b.gap-a.gap);
 const cut=gaps[0];
 if(!cut||cut.gap<Math.max(minGutter??0,1.5*h)||(gaps[1]?.gap??0)>=Math.max(minGutter??0,1.5*h))return;
 const left=candidates.slice(0,cut.index),rightItems=candidates.slice(cut.index),key=text(left),value=text(rightItems);
 if(delimiter&&(delimiter.box.x<right(left.at(-1)!.box)||right(delimiter.box)>rightItems[0].box.x))return;
 // Compact identifiers, labels and field keys; normal sentences do not
 // become keys merely because a separate text column begins at the same Y.
 if(key.length>24||key.split(/\s+/).length>3||!/\p{L}/u.test(key)||/[.!?]$/.test(key)||!value||value.length>160)return;
 const l=union(left.map(i=>i.box)),r=union(rightItems.map(i=>i.box));
 if(Math.abs(mid(l)-mid(r))>.5*h||l.width>Math.max(4*h,r.width*1.25))return;
 return {left,right:rightItems,l,r,y:(mid(l)+mid(r))/2,height:h,delimiter};
}

/** Associate bounded physical lines only where the neighboring explicit
 * separator and value lanes corroborate ownership. Mutation is atomic. */
function attachContinuation(previous:Pair,lines:Item[][],next:Pair):boolean{
 if(!previous.delimiter||!next.delimiter||previous.lastY!==undefined||!lines.length)return false;
 const h=median([previous.height,next.height,...lines.flat().map(i=>i.box.height)]);
 if(!h||Math.abs(previous.l.x-next.l.x)>.6*h||
   Math.abs(previous.delimiter.box.x-next.delimiter.box.x)>.5*h||
   Math.abs(previous.r.x-next.r.x)>.6*h)return false;
 const start=previous.r.x,end=Math.max(right(previous.r),right(next.r))+h;
 const additions:Item[]=[];let box=previous.r,lastY=previous.y,lastPitch=0;
 for(const items of lines){
  if(!items.length)return false;
  const ordered=items.slice().sort((a,b)=>a.box.x-b.box.x);
  const b=union(ordered.map(i=>i.box)),y=mid(b),pitch=y-lastY;
  if(Math.abs(b.x-start)>.6*h||b.x<right(previous.delimiter.box)||right(b)>end||
    ordered.some(i=>/^[:=]$/.test(i.word.text.trim()))||pitch<.85*h||pitch>1.8*h||
    lastPitch&&Math.abs(pitch-lastPitch)>.25*h)return false;
  additions.push(...ordered);box=union([box,b]);lastY=y;lastPitch=pitch;
 }
 const gap=next.y-lastY;
 if(gap<=lastPitch||gap>3.2*h)return false;
 previous.right=[...previous.right,...additions];previous.r=box;previous.lastY=lastY;
 return true;
}
