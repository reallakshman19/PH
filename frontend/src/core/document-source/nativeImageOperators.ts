/** Classification of PDF image-paint operations, not a count of decoded
 * images or painted instances (repeat/group operations may contain several).
 * Accept the interpreter's OPS mapping to keep CAD geometry renderer-neutral.
 */
const imagePaintNames = [
  'paintImageMaskXObject', 'paintImageMaskXObjectGroup', 'paintImageXObject',
  'paintInlineImageXObject', 'paintInlineImageXObjectGroup', 'paintImageXObjectRepeat',
  'paintImageMaskXObjectRepeat', 'paintSolidColorImageMask',
] as const;
export function isNativeImagePaintOperator(op: number, codes: Readonly<Record<string, number>>): boolean {
  return imagePaintNames.some(name => typeof codes[name] === 'number' && op === codes[name]);
}
export function inspectNativeImagePaint(operators: readonly number[], codes: Readonly<Record<string, number>>) {
  let paintOperationCount = 0, simplePaintOperationCount = 0, hasTransparencyGroup = false;
  for (const op of operators) {
    if (op === codes.beginGroup) hasTransparencyGroup = true;
    if (!isNativeImagePaintOperator(op, codes)) continue;
    paintOperationCount++;
    if (op === codes.paintImageXObject || op === codes.paintInlineImageXObject) simplePaintOperationCount++;
  }
  return {
    hasRasterImage: paintOperationCount > 0,
    paintOperationCount, simplePaintOperationCount, hasTransparencyGroup,
    oneBoxPerPaintPossible: !hasTransparencyGroup && paintOperationCount === simplePaintOperationCount,
  };
}
