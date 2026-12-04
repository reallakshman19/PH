import type { OcrAffineTransform, OcrTableBlock, OcrWord, PdfRect } from './types';
import { projectRectWithAffineTransform } from './ocrViewportGeometry';
import { detectOcrTables } from './tables/ocrTableDetector';
import { containsRegionRect } from './guidedRegionGeometry';

/** Explicit table insertion only: reuse the OCR detector on already recognized
 * words. If it does not recover a single complete table, preserve the original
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
  const found=detectOcrTables({words:projected,pageWidth:display.width,pageHeight:display.height,
    pageIndex:input.pageIndex,coordinateOrigin:transform?'top-left':'bottom-left'});
  if(found.length===1){
    const ids=new Set(found[0].wordIds??[]);
    if(words.length&&words.every(w=>ids.has(w.id))){
      return {block:{...found[0],id:input.id,rect:display,bbox:display},
        warnings:['Ruled grid unavailable; existing OCR word-based table layout used.']};
    }
  }
  // Do not manufacture columns or discard text when the existing detector
  // finds no table, multiple tables or an incomplete grid.
  const text=words.length?words.map((w,i)=>i===0?w.text:
    (w.lineId&&w.lineId!==words[i-1].lineId?'\n':' ')+w.text).join(''):input.text??'';
  return {block:{id:input.id,type:'table',pageIndex:input.pageIndex,rect:display,bbox:display,
    text,rows:[{id:input.id+'-row',cells:[{id:input.id+'-cell',text,confidence:0,bbox:display}]}]},
    warnings:[text?'Grid unavailable; recognized text retained in an editable cell.':'No reading available; inserted an editable blank cell.']};
}
