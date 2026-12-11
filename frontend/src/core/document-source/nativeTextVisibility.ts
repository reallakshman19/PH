import { OPS } from 'pdfjs-dist';

/** Text extraction still sees clipped or hidden text, so only draft when paint is unambiguous. */
export function classifyNativeTextPaint(operators: { fnArray: readonly number[]; argsArray?: readonly unknown[] }): 'visible'|'clipped'|'unsupported' {
  if (!operators.argsArray || operators.argsArray.length !== operators.fnArray.length) return 'unsupported';
  let hasText = false, clipped=false;
  for (const [index, op] of operators.fnArray.entries()) {
    const args = operators.argsArray[index];
    if (op === OPS.showText || op === OPS.showSpacedText) hasText = true;
    if (op === OPS.clip || op === OPS.eoClip) clipped=true;
    if (op === OPS.paintFormXObjectBegin || op === OPS.beginGroup) return 'unsupported';
    if (op === OPS.setTextRenderingMode && (!Array.isArray(args) || ![0, 1, 2].includes(args[0]))) return 'unsupported';
    if (op === OPS.beginMarkedContentProps && Array.isArray(args) && args[0] === 'OC') return 'unsupported';
    if (op === OPS.setGState && Array.isArray(args) && Array.isArray(args[0])) {
      if (args[0].some((entry: unknown) => Array.isArray(entry)
        && (entry[0] === 'SMask' || ((entry[0] === 'ca' || entry[0] === 'CA') && entry[1] !== 1)))) return 'unsupported';
    }
  }
  return hasText?(clipped?'clipped':'visible'):'unsupported';
}


/** Strict formula inference still requires unambiguous visible paint. */
export function hasVisibleNativeText(operators: {fnArray:readonly number[];argsArray?:readonly unknown[]}):boolean{
 return classifyNativeTextPaint(operators)==='visible';
}

/** Later paint can cover previously stored text even without clipping.
 * This requests rendered evidence only; it does not establish occlusion. */
export function hasLaterNativePaint(operators:{fnArray:readonly number[]}):boolean{
 let textPainted=false;
 for(const op of operators.fnArray){
  if(op===OPS.showText||op===OPS.showSpacedText)textPainted=true;
  else if(textPainted&&(op===OPS.fill||op===OPS.eoFill||op===OPS.fillStroke||op===OPS.eoFillStroke
    ||op===OPS.paintImageXObject||op===OPS.paintInlineImageXObject||op===OPS.constructPath))return true;
 }
 return false;
}

/** Explicit non-painting text operators warrant raster recognition even on
 * a textured background. This is page-level evidence, not a mapping from
 * PDF operators to individual extracted runs. */
export function hasNonPaintingNativeText(operators:{fnArray:readonly number[];argsArray?:readonly unknown[]}):boolean{
 if(!operators.argsArray||operators.argsArray.length!==operators.fnArray.length)return false;
 let mode=0;const stack:number[]=[];
 for(const [i,op] of operators.fnArray.entries()){
  const args=operators.argsArray[i];
  if(op===OPS.save||op===OPS.paintFormXObjectBegin)stack.push(mode);
  else if(op===OPS.restore||op===OPS.paintFormXObjectEnd)mode=stack.pop()??0;
  else if(op===OPS.setTextRenderingMode&&Array.isArray(args)&&typeof args[0]==='number')mode=args[0];
  else if((op===OPS.showText||op===OPS.showSpacedText)&&(mode===3||mode===7))return true;
 }
 return false;
}
