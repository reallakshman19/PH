import { OPS } from 'pdfjs-dist';

/** Text extraction still sees clipped or hidden text, so only draft when paint is unambiguous. */
export function hasVisibleNativeText(operators: { fnArray: readonly number[]; argsArray?: readonly unknown[] }): boolean {
  if (!operators.argsArray || operators.argsArray.length !== operators.fnArray.length) return false;
  let hasText = false;
  for (const [index, op] of operators.fnArray.entries()) {
    const args = operators.argsArray[index];
    if (op === OPS.showText || op === OPS.showSpacedText) hasText = true;
    if (op === OPS.clip || op === OPS.eoClip || op === OPS.paintFormXObjectBegin || op === OPS.beginGroup) return false;
    if (op === OPS.setTextRenderingMode && (!Array.isArray(args) || ![0, 1, 2].includes(args[0]))) return false;
    if (op === OPS.beginMarkedContentProps && Array.isArray(args) && args[0] === 'OC') return false;
    if (op === OPS.setGState && Array.isArray(args) && Array.isArray(args[0])) {
      if (args[0].some((entry: unknown) => Array.isArray(entry)
        && (entry[0] === 'SMask' || ((entry[0] === 'ca' || entry[0] === 'CA') && entry[1] !== 1)))) return false;
    }
  }
  return hasText;
}

