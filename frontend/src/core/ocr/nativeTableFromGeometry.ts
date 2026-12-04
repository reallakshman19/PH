import { OPS } from 'pdfjs-dist';
import { extractVectorsFromOperatorList } from '../cad-geometry/pdfOperatorVectorExtractor';
import { projectRectWithAffineTransform } from './ocrViewportGeometry';
import { reconstructTable } from '../../../packages/table-pro/src/reconstruction.js';
import { occupancy } from '../../../packages/table-pro/src/core.js';
import type { OcrAffineTransform,OcrTableBlock,OcrWord,PdfRect } from './types';

/** Adapt existing PDF vector extraction and existing Table Pro reconstruction.
 * No new PDF parser or OCR recognition. Only use a ruled result that retains
 * every available word. Otherwise the existing OCR fallback remains usable. */
export function nativeTableFromGeometry(input:{
  operators:{fnArray:readonly number[];argsArray:readonly unknown[]};
  transform:OcrAffineTransform;rect:PdfRect;words:readonly OcrWord[];pageIndex:number;
}):OcrTableBlock|undefined{
  const region=projectRectWithAffineTransform(input.rect,input.transform);
  const {geometry}=extractVectorsFromOperatorList({...input.operators,ops:OPS as unknown as Record<string,number>},{
    pageNumber:input.pageIndex+1,viewportTransform:[...input.transform],
    extractOptions:{regionRect:region,includeFillOnlyPaths:false},
  });
  const lines=geometry.lines.map(l=>({x1:l.start.x,y1:l.start.y,x2:l.end.x,y2:l.end.y}));
  for(const r of geometry.rectangles){
    const x=r.x,y=r.y,w=r.width,h=r.height;
    lines.push({x1:x,y1:y,x2:x+w,y2:y},{x1:x+w,y1:y,x2:x+w,y2:y+h},
      {x1:x+w,y1:y+h,x2:x,y2:y+h},{x1:x,y1:y+h,x2:x,y2:y});
  }
  if(lines.length<4||!input.words.length)return;
  const result=reconstructTable({region,lines,mode:'ruled',tokens:input.words.map(word=>({
    ...projectRectWithAffineTransform(word.bbox,input.transform),text:word.text,id:word.id,confidence:word.confidence,
  }))});
  if(result.method!=='ruled'||result.assignments.length!==input.words.length)return;
  const {grid,bounds}=occupancy(result.table),x=result.xBoundaries,y=result.yBoundaries;
  if(x.length<3||y.length<3)return;
  const rows=result.table.rows.map((row,r)=>({id:row.id,cells:result.table.columns.flatMap((_,c)=>{
    const id=grid[r][c]!,b=bounds.get(id)!;
    if(b.r0!==r||b.c0!==c)return [];
    return [{id,text:result.table.cells[id].text,confidence:Math.min(1,...result.assignments.filter(a=>a.cellId===id).map(a=>input.words[a.tokenIndex].confidence)),
      rowSpan:b.r1-b.r0+1,colSpan:b.c1-b.c0+1,
      bbox:{x:x[c],y:y[r],width:x[b.c1+1]-x[c],height:y[b.r1+1]-y[r]}}];
  })}));
  return {id:'native-table-'+input.pageIndex,type:'table',pageIndex:input.pageIndex,rect:region,bbox:region,rows,
    wordIds:input.words.map(w=>w.id),source:'native-pdf'};
}
