import { persistentNativeGutter } from './persistentNativeGutter';
import { compactNativeTextRuns, explicitBulletItems, isSourceNoteMarker, isSourceLeaderEntry } from '../ocr/nativeOcrTextRuns';
import type { NativeOcrTextRun,OcrAffineTransform,OcrLine,OcrAnyBlock,OcrWord,PdfRect } from '../ocr/types';
import type { NativeTableRun } from './nativeTableRuns';
import { projectRectWithAffineTransform } from '../ocr/ocrViewportGeometry';
import { sortOcrBlocksInReadingOrder,sortEdgeSeparatedPageBlocks } from '../ocr/layout/readingOrderSorter';

type Positioned={word:NativeTableRun;box:PdfRect;baseline:number;height:number;horizontal:boolean};
type PhysicalLine={line:OcrLine;display:PdfRect;baseline:number;size:number;horizontal:boolean;runs:NativeOcrTextRun[];bodyStart?:number};
const right=(r:PdfRect)=>r.x+r.width;
const bottom=(r:PdfRect)=>r.y+r.height;
function union(a:PdfRect,b:PdfRect):PdfRect{
 const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
 return {x,y,width:Math.max(right(a),right(b))-x,height:Math.max(bottom(a),bottom(b))-y};
}
function median(v:number[]){const s=v.slice().sort((a,b)=>a-b);return s[Math.floor(s.length/2)]??0;}
/** Source-owned measured runs, split at physical whitespace before reading
 * order. A line cannot span a column gutter merely because baselines match.
 * Geometric criteria scale with measured type size; no inferred glyph widths. */
export function buildNativeProseLayout(words:readonly NativeTableRun[],tables:OcrAnyBlock[],transform:OcrAffineTransform,pageIndex:number){
 const [a,b,c,d,,f]=transform;
 const pointScale=Math.hypot(a,b);
 const positioned:Positioned[]=words.map(word=>{
  const n=word.nativeRun,box=projectRectWithAffineTransform(word.bbox,transform);
  return {word,box,baseline:b*n.baseline[0]+d*n.baseline[1]+f,height:box.height,
   horizontal:Math.abs(b*n.axis[0]+d*n.axis[1])<=.05*Math.abs(a*n.axis[0]+c*n.axis[1])&&a*n.axis[0]+c*n.axis[1]>0};
 });
 const horizontal=positioned.filter(p=>p.horizontal).sort((p,q)=>p.baseline-q.baseline||p.box.x-q.box.x||p.word.id.localeCompare(q.word.id));
 const rows:Positioned[][]=[];
 for(const p of horizontal){
  const last=rows.at(-1);
  if(last&&Math.abs(p.baseline-last[0].baseline)<=.25*Math.max(p.height,last[0].height))last.push(p);
  else rows.push([p]);
 }
 const separatesColumns=persistentNativeGutter(rows);
 const groups:Positioned[][]=[];
 for(const row of rows){
  const sorted=row.slice().sort((p,q)=>p.box.x-q.box.x||p.word.id.localeCompare(q.word.id));
  let group:Positioned[]=[];
  for(const p of sorted){
   const prev=group.at(-1);
   if(prev&&(p.box.x-right(prev.box)>2*Math.max(prev.height,p.height)||separatesColumns(prev,p))){
    const explicitMarker=group.length===1&&isSourceNoteMarker(prev.word.text,prev.word.nativeRun.typography?.fontFamily)&&p.box.x-right(prev.box)<=5*Math.max(prev.height,p.height);
    if(!explicitMarker){groups.push(group);group=[];}
   }
   group.push(p);
  }
  if(group.length)groups.push(group);
 }
 groups.push(...positioned.filter(p=>!p.horizontal).map(p=>[p]));
 const lineRecords:PhysicalLine[]=groups.map(group=>{
  const first=group[0],id=first.word.id+':line';
  const runs:NativeOcrTextRun[]=[];let previous:Positioned|undefined;
  const marker=group.length>1&&isSourceNoteMarker(first.word.text,first.word.nativeRun.typography?.fontFamily)&&group[1].box.x-right(first.box)>.12*Math.max(first.height,group[1].height);
  const marks=bindNativeVectorMarks(group);
  const attached=new Set([...marks.values()].flat());
  for(const p of group){
   if(attached.has(p))continue;
   if(previous&&(previous.word.nativeRun.trailingSpace||p.word.nativeRun.leadingSpace||
      p.box.x-right(previous.box)>.12*Math.max(previous.height,p.height)))runs.push({text:marker&&previous===first?'\t':' ',fontSizePt:previous.word.nativeRun.height*pointScale,...previous.word.nativeRun.typography});
   runs.push({text:p.word.text,fontSizePt:p.word.nativeRun.height*pointScale,...p.word.nativeRun.typography});
   // Keep the raw measured mark as a source word, while the editable
   // reading attaches it to its uniquely witnessed base.
   for(const mark of marks.get(p)??[])runs.push({text:mark.word.text,fontSizePt:p.word.nativeRun.height*pointScale,...p.word.nativeRun.typography});
   previous=p;
  }
  const text=runs.map(r=>r.text).join('');
  const bbox=group.map(p=>p.word.bbox).reduce(union);
  return {line:{id,pageIndex,text,bbox,confidence:Math.min(...group.map(p=>p.word.confidence)),wordIds:group.map(p=>p.word.id),source:'native-pdf',
   ...(first.horizontal?{nativeBaseline:{origin:first.word.nativeRun.baseline,axis:first.word.nativeRun.axis}}:{})},
   display:group.map(p=>p.box).reduce(union),baseline:first.baseline,size:median(group.map(p=>p.word.nativeRun.height*pointScale)),horizontal:first.horizontal,runs:compactNativeTextRuns(runs),...(marker?{bodyStart:group[1].box.x}:{})};
 });
 // Estimate body size from the actual measured text population, not a
 // hard-coded font. Heading classification is conservative and editable.
 const weighted=positioned.filter(p=>p.horizontal).map(p=>({height:p.height,weight:Math.min(40,p.word.text.length)})).sort((p,q)=>p.height-q.height);
 const half=weighted.reduce((n,p)=>n+p.weight,0)/2;let count=0;
 const body=weighted.find(p=>(count+=p.weight)>=half)?.height??0;
 const byId=new Map(lineRecords.map(r=>[r.line.id,r]));
 const provisional:OcrAnyBlock[]=lineRecords.map(({line,size,horizontal,runs})=>{
  const heading=horizontal&&body>0&&size>=body*1.25&&line.text.length<=100;
  const caption=/^(?:fig(?:ure)?\.?|table)\s+\d/i.test(line.text);
  return {id:line.id,type:caption?'caption':heading?'heading':'paragraph',pageIndex,text:line.text,rect:line.bbox,bbox:line.bbox,
   source:'native-pdf',confidence:line.confidence,wordIds:line.wordIds,lineIds:[line.id],nativeFontSizePt:size,nativeTextRuns:runs,
   ...(heading?{headingLevel:size>=body*1.65?1:2}:{})};
 });
 const ordered=sortOcrBlocksInReadingOrder([...provisional,...tables],{viewportTransform:transform,geometryProvenance:'pdf-user-space-v2'});
 const blocks:OcrAnyBlock[]=[];
 let prevLine:PhysicalLine|undefined;
 for(const block of ordered){
  const current=byId.get(block.id),previous=blocks.at(-1);
  // Only successive compatible lines in the same physical column may join.
  // Tables, captions, headings and nonhorizontal runs interrupt grouping.
  const dy=current&&prevLine?current.baseline-prevLine.baseline:0;
  const same=block.type==='paragraph'&&previous?.type==='paragraph'&&current?.horizontal&&prevLine?.horizontal
   &&dy>=.7*prevLine.size&&dy<=1.8*prevLine.size
   &&Math.abs((current.bodyStart??current.display.x)-(prevLine.bodyStart??prevLine.display.x))<=.8*prevLine.size
   &&Math.abs(current.size-prevLine.size)<=.15*prevLine.size
   &&Math.min(right(current.display),right(prevLine.display))>Math.max(current.display.x,prevLine.display.x);
  const bulletCompatible=previous?.text?.startsWith('• ')===block.text?.startsWith('• ')||!!prevLine?.bodyStart&&!current?.bodyStart;
  if(same&&previous&&current&&bulletCompatible&&!isSourceLeaderEntry(previous.text??'')&&!isSourceLeaderEntry(block.text??'')){
   previous.text=(previous.text??'')+'\n'+(block.text??'');
   previous.nativeTextRuns=compactNativeTextRuns([...(previous.nativeTextRuns??[]),{text:'\n',fontSizePt:previous.nativeFontSizePt},...(block.nativeTextRuns??[])]);
   previous.rect=union(previous.rect,block.rect);previous.bbox=previous.rect;
   previous.wordIds=[...(previous.wordIds??[]),...(block.wordIds??[])];previous.lineIds=[...(previous.lineIds??[]),...(block.lineIds??[])];
  }else blocks.push({...block});
  prevLine=current;
 }
 for(const block of blocks)if(block.type==='paragraph'&&explicitBulletItems(block.text??''))block.type='list';
 const finalBlocks=joinNativeFigureCaptionLines(sortEdgeSeparatedPageBlocks(blocks,{viewportTransform:transform,geometryProvenance:'pdf-user-space-v2'})??blocks,transform);
 const blockOwner=new Map<string,string>();
 for(const block of finalBlocks)for(const id of block.wordIds??[])blockOwner.set(id,block.id);
 const lineOwner=new Map<string,string>();
 for(const {line} of lineRecords)for(const id of line.wordIds)lineOwner.set(id,line.id);
 const lines=lineRecords.map(({line})=>({...line,blockId:blockOwner.get(line.wordIds[0])}));
 const outputWords:OcrWord[]=words.map(({id,pageIndex,text,normalizedText,confidence,bbox,source})=>({id,pageIndex,text,normalizedText,confidence,bbox,source,lineId:lineOwner.get(id),blockId:blockOwner.get(id)}));
 return {blocks:finalBlocks,lines,words:outputWords};
}

/** A wrapped caption is one semantic object. Only merge an immediately
 * following compatible single physical line; keep both source line IDs. */
export function joinNativeFigureCaptionLines(blocks:readonly OcrAnyBlock[],transform:OcrAffineTransform):OcrAnyBlock[]{
 const result:OcrAnyBlock[]=[];
 for(const block of blocks){
  const previous=result.at(-1);
  if(previous?.type==='caption'&&/^\s*fig(?:ure)?\.?\s*\d/iu.test(previous.text??'')&&!/[.!?]\s*$/u.test(previous.text??'')&&block.type==='paragraph'&&block.lineIds?.length===1){
   const size=previous.nativeFontSizePt,other=block.nativeFontSizePt;
   const a=projectRectWithAffineTransform(previous.rect,transform),b=projectRectWithAffineTransform(block.rect,transform);
   const gap=b.y-bottom(a),center=Math.abs(a.x+a.width/2-b.x-b.width/2);
   if(size&&other&&Math.abs(size-other)<=.15*size&&gap>=0&&gap<=size&&center<=.25*size&&b.width<=a.width){
    const rect=union(previous.rect,block.rect);
    result[result.length-1]={...previous,rect,bbox:rect,text:(previous.text??'')+' '+(block.text??''),wordIds:[...(previous.wordIds??[]),...(block.wordIds??[])],lineIds:[...(previous.lineIds??[]),...(block.lineIds??[])],nativeTextRuns:compactNativeTextRuns([...(previous.nativeTextRuns??[]),{text:' ',fontSizePt:size},...(block.nativeTextRuns??[])])};
    continue;
   }
  }
  result.push(block);
 }
 return result;
}

/** A detached zero-advance vector mark can precede or follow its base in
 * PDF paint order. A unique nearby letter origin on the same measured
 * baseline is required; uncertain marks remain separate source readings. */
export function bindNativeVectorMarks(group:readonly Positioned[]):Map<Positioned,Positioned[]>{
 const result=new Map<Positioned,Positioned[]>();
 for(const mark of group){
  if(!mark.horizontal||mark.word.nativeRun.advance!==0||mark.word.text!=='⃗'||!Number.isFinite(mark.height)||mark.height<=0)continue;
  const candidates=group.filter(base=>base!==mark&&base.horizontal&&base.word.nativeRun.advance>0&&/^\p{L}$/u.test(base.word.text)&&Number.isFinite(base.height)&&base.height>0&&Math.abs(base.height-mark.height)<=.15*Math.max(base.height,mark.height)&&Math.abs(base.box.x-mark.box.x)<=.15*base.height&&Math.abs(base.baseline-mark.baseline)<=.25*base.height);
  if(candidates.length!==1)continue;
  const base=candidates[0],owned=result.get(base)??[];owned.push(mark);result.set(base,owned);
 }
 // Competing marks over one base are not an unambiguous attachment.
 for(const [base,marks] of result)if(marks.length!==1)result.delete(base);
 return result;
}
