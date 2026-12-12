import type {OcrPageResult,OcrAnyBlock,PdfRect} from '../types';
import {projectRectWithAffineTransform,cloneNativeLineBaseline} from '../ocrViewportGeometry';
import {isSourceNoteMarker} from '../nativeOcrTextRuns';
import {createRasterTypographyEvidence} from './rasterTypographyEvidence';
import type {SourceBlockRect} from '../../writer-v2/export/docx/sourceBlockLayout';
/** Physical reading lanes and measured baseline pitch. A text bounding box
 * is an ink envelope, not the width of a Word paragraph. Use adjacent source
 * blocks only where their vertical ranges actually overlap. */
export function createSourceBlockGeometryMeasurer(page:OcrPageResult):(block:OcrAnyBlock,rect:PdfRect)=>SourceBlockRect{
 const transform=page.viewportTransform;
 if(!transform)return (_block,rect)=>rect;
 const rasterEvidence=createRasterTypographyEvidence(page);
 const projected=page.blocks.flatMap(block=>block.rect?[{block,rect:projectRectWithAffineTransform(block.rect,transform)}]:[]);
 const linesById=new Map((page.lines??[]).map(l=>[l.id,l]));
 const lineCounts=new Map<string,number>(),lineClaims=new Map<string,number>();
 for(const line of page.lines??[])lineCounts.set(line.id,(lineCounts.get(line.id)??0)+1);
 for(const b of page.blocks)for(const id of b.lineIds??[])lineClaims.set(id,(lineClaims.get(id)??0)+1);
 const byWord=new Map((page.words??[]).map(w=>[w.id,w]));
 return (block,rect)=>{
 const overlap=(a:PdfRect,b:PdfRect)=>Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
 let laneRight=Infinity;
 for(const other of projected){
  if(other.block===block||other.block.id===block.id)continue;
  const r=other.rect;
  if(r.x>=rect.x+rect.width&&overlap(rect,r)>=.5*Math.min(rect.height,r.height))laneRight=Math.min(laneRight,r.x);
 }
 const sourceLines=(block.lineIds??[]).flatMap(id=>linesById.get(id)??[]);
 const exactNativeLines=block.source==='native-pdf'&&sourceLines.length>1&&sourceLines.length===block.lineIds?.length&&new Set(block.lineIds).size===sourceLines.length&&sourceLines.map(line=>line.text).join('\n')===block.text;
 const lines=sourceLines.map(line=>projectRectWithAffineTransform(line.bbox,transform)).sort((a,b)=>a.y-b.y);
 // Prefer the measured source baseline over the ink-envelope top. Different
 // font heights on successive lines can move the latter without moving pitch.
 // The PDF-space observation remains reversible across page transforms.
 const baselineEvidence=exactNativeLines&&sourceLines.some(line=>line.nativeBaseline!==undefined);
 const baselines=baselineEvidence?sourceLines.map(line=>{
  const n=cloneNativeLineBaseline(line.nativeBaseline);
  if(!n||page.geometryProvenance!=='pdf-user-space-v2'||lineCounts.get(line.id)!==1||lineClaims.get(line.id)!==1||
     line.source!=='native-pdf'||line.blockId!==block.id||line.pageIndex!==(page.pageIndex??page.pageNumber-1)||
     (page.pageId&&line.pageId!==page.pageId))return;
  const [a,b,c,d,,f]=transform,[u,v]=n.axis,[x,y]=n.origin;
  const dx=a*u+c*v,dy=b*u+d*v;
  if(!(dx>0)||Math.abs(dy)>.05*dx)return;
  const baseline=b*x+d*y+f;
  return Number.isFinite(baseline)?baseline:undefined;
 }):undefined;
 const pitches=baselines?(baselines.every((y):y is number=>y!==undefined)?
  baselines.slice(1).map((y,i)=>y-baselines[i]):[]):lines.slice(1).map((r,i)=>r.y-lines[i].y);
 const median=pitches.slice().sort((a,b)=>a-b)[Math.floor(pitches.length/2)];
 const linePitch=pitches.length&&median>0&&pitches.every(p=>Math.abs(p-median)<=median*.2)&&lines.every(r=>r.height<=median)?median:undefined;
 const first=(block.lineIds??[]).flatMap(id=>linesById.get(id)??[])[0];
 const firstWords=(first?.wordIds??[]).flatMap(id=>byWord.get(id)??[]).map(w=>({w,box:projectRectWithAffineTransform(w.bbox,transform)})).sort((a,b)=>a.box.x-b.box.x);
 const bodyStart=firstWords.length>=2&&isSourceNoteMarker(firstWords[0].w.text,block.nativeTextRuns?.[0]?.fontFamily)&&block.text?.includes('\t')?firstWords[1].box.x:undefined;
 const measuredLines=lines.length&&lines.every(l=>l.width>0&&l.height>0&&Number.isFinite(l.height));
 const repeatedMarker=bodyStart!==undefined&&exactNativeLines&&sourceLines.every(line=>{
  const words=(line.wordIds??[]).flatMap(id=>byWord.get(id)??[]).map(w=>({w,box:projectRectWithAffineTransform(w.bbox,transform)})).sort((a,b)=>a.box.x-b.box.x);
  return words.length>=2&&isSourceNoteMarker(words[0].w.text,block.nativeTextRuns?.[0]?.fontFamily)&&line.text.includes('\t')&&Math.abs(words[0].box.x-firstWords[0].box.x)<=words[0].box.width&&Math.abs(words[1].box.x-bodyStart)<=words[0].box.width;
 });
 // Width evidence is in the original owned line order, never in sorted
 // bounding-box order. A different start, stale owner or changed literal
 // keeps the established editable layout rather than fabricating spacing.
 const lineAdvances=exactNativeLines&&block.type==='paragraph'&&bodyStart===undefined&&baselines?.every(y=>y!==undefined)
  &&baselines.every((y,i)=>i===0||y!>baselines[i-1]!)&&lines.every(r=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0&&Math.abs(r.x-rect.x)<=1/20)
  ?sourceLines.map(line=>({text:line.text,width:projectRectWithAffineTransform(line.bbox,transform).width})):undefined;
 return {...rect,...rasterEvidence(block),...(lineAdvances?{lineAdvances}:{}),...(Number.isFinite(laneRight)?{laneRight}:{}),...(linePitch?{linePitch}:{}),
  ...(measuredLines?{lineCount:lines.length,lineInkHeight:Math.max(...lines.map(l=>l.height)),...(exactNativeLines?{exactNativeLines:true}:{})}:{}),...(bodyStart!==undefined?{hangingBodyX:bodyStart,...(repeatedMarker?{repeatedMarker:true}:{})}:{})};
}
}
export function measureSourceBlockGeometry(page:OcrPageResult,block:OcrAnyBlock,rect:PdfRect):SourceBlockRect{
 return createSourceBlockGeometryMeasurer(page)(block,rect);
}
