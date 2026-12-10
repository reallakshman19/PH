import type {OcrPageResult,OcrAnyBlock,PdfRect} from '../types';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import type {SourceBlockRect} from '../../writer-v2/export/docx/sourceBlockLayout';
/** Physical reading lanes and measured baseline pitch. A text bounding box
 * is an ink envelope, not the width of a Word paragraph. Use adjacent source
 * blocks only where their vertical ranges actually overlap. */
export function measureSourceBlockGeometry(page:OcrPageResult,block:OcrAnyBlock,rect:PdfRect):SourceBlockRect{
 const transform=page.viewportTransform;
 if(!transform)return rect;
 const overlap=(a:PdfRect,b:PdfRect)=>Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
 const neighbors=page.blocks.flatMap(other=>{
  if(other===block||other.id===block.id||!other.rect)return [];
  const r=projectRectWithAffineTransform(other.rect,transform);
  return r.x>=rect.x+rect.width&&overlap(rect,r)>=.5*Math.min(rect.height,r.height)?[r.x]:[];
 });
 const linesById=new Map((page.lines??[]).map(l=>[l.id,l]));
 const lines=(block.lineIds??[]).flatMap(id=>{const line=linesById.get(id);return line?[projectRectWithAffineTransform(line.bbox,transform)]:[];}).sort((a,b)=>a.y-b.y);
 const pitches=lines.slice(1).map((r,i)=>r.y-lines[i].y);
 const median=pitches.slice().sort((a,b)=>a-b)[Math.floor(pitches.length/2)];
 const linePitch=pitches.length&&median>0&&pitches.every(p=>Math.abs(p-median)<=median*.2)&&lines.every(r=>r.height<=median)?median:undefined;
 const measuredLines=lines.length&&lines.every(l=>l.width>0&&l.height>0&&Number.isFinite(l.height));
 return {...rect,...(neighbors.length?{laneRight:Math.min(...neighbors)}:{}),...(linePitch?{linePitch}:{}),
  ...(measuredLines?{lineCount:lines.length,lineInkHeight:Math.max(...lines.map(l=>l.height))}:{})};
}
