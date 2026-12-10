import type { OcrAffineTransform, OcrTableBlock, OcrWord, PdfRect } from './types';
import { projectRectWithAffineTransform } from './ocrViewportGeometry';
import { detectOcrTables } from './tables/ocrTableDetector';
import { containsRegionRect } from './guidedRegionGeometry';

/** Explicit table insertion only: reuse the OCR detector on already recognized
 * words. If it recovers a partial table, preserve its actual cells and residual text. Otherwise preserve the original
 * reading as editable text instead of inventing a grid or losing residual words. */
export function recoverOcrTableForInsertion(input:{
  id:string;pageIndex:number;rect:PdfRect;words:readonly OcrWord[];
  viewportTransform?:OcrAffineTransform;text?:string;
}):{block:OcrTableBlock;warnings:string[]} {
  const words=input.words.filter(w=>containsRegionRect(input.rect,w.bbox)&&w.text.trim());
  const transform=input.viewportTransform;
  const project=(r:PdfRect)=>transform?projectRectWithAffineTransform(r,transform):r;
  const display=project(input.rect);
  const projected=words.map(w=>({...w,bbox:project(w.bbox)}));
  const warnings:string[]=[];
  let found:OcrTableBlock[]=[];
  try{found=detectOcrTables({words:projected,pageWidth:display.width,pageHeight:display.height,
    pageIndex:input.pageIndex,coordinateOrigin:transform?'top-left':'bottom-left'});}
  catch(cause){warnings.push('Table layout detection unavailable: '+String(cause));}
  if(found.length===1){
    const ids=new Set(found[0].wordIds??[]);
    const residual=words.filter(w=>!ids.has(w.id));
    const grid=found[0];
    if(words.some(w=>ids.has(w.id))&&grid.rows.length){
      const rows=[...grid.rows];
      if(residual.length){
        const text=joinWords(residual);
        const columns=Math.max(1,...rows.map(row=>row.cells.reduce((n,c)=>n+(c.colSpan??1),0)));
        // The note's editable merged cell spans the actual grid, not the
        // larger user selection (which may include margins and annotations).
        const measured=residual.map(word=>project(word.bbox));
        const y=Math.min(...measured.map(box=>box.y)),bottom=Math.max(...measured.map(box=>box.y+box.height));
        const bbox={x:grid.rect.x,y,width:grid.rect.width,height:bottom-y};
        rows.push({id:input.id+'-residual-row',cells:[{id:input.id+'-residual-cell',text,confidence:0,bbox,colSpan:columns,rowSpan:1}]});
        warnings.push('Unassigned recognized text retained in a separate editable recovery row; not assigned to guessed columns.');
      }
      return {block:{...grid,id:input.id,rect:display,bbox:display,rows,text:joinWords(words)},
        warnings:[...warnings,'Ruled grid unavailable; existing OCR word-based table layout used.']};
    }
  }
  // Do not manufacture columns or discard text when the existing detector
  // finds no table, multiple tables or an incomplete grid.
  const text=words.length?joinWords(words):input.text??'';
  return {block:{id:input.id,type:'table',pageIndex:input.pageIndex,rect:display,bbox:display,
    text,rows:[{id:input.id+'-row',cells:[{id:input.id+'-cell',text,confidence:0,bbox:display}]}]},
    warnings:[...warnings,text?'Grid unavailable; recognized text retained in an editable cell.':'No reading available; inserted an editable blank cell.']};
}

function joinWords(words:readonly OcrWord[]):string{
  return words.map((w,i)=>i===0?w.text:(w.lineId&&w.lineId!==words[i-1].lineId?'\n':' ')+w.text).join('');
}
