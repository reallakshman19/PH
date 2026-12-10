/** Form layout uses the original inherited page-space transform, not a
 * viewport transform. Inverse coordinates keep the private Form's BBox. */
export function invertFormLayoutTransform(matrix: readonly number[]): [number, number, number, number, number, number] {
  if (matrix.length !== 6 || !matrix.every(Number.isFinite)) throw Error('The Form coordinate transform is invalid.');
  const [a,b,c,d,e,f] = matrix;
  const det = a*d-b*c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) throw Error('The Form coordinate transform is singular.');
  const inverse: [number,number,number,number,number,number] =
    [d/det,-b/det,-c/det,a/det,(c*f-d*e)/det,(b*e-a*f)/det];
  if (!inverse.every(Number.isFinite)) throw Error('The Form coordinate transform is invalid.');
  return inverse;
}
export function formLayoutClipContains(matrix: readonly number[], box: readonly number[], x: number, y: number): boolean {
  if (box.length !== 4 || ![...box,x,y].every(Number.isFinite)) return false;
  try {
    const [a,b,c,d,e,f] = invertFormLayoutTransform(matrix);
    const u = a*x+c*y+e, v = b*x+d*y+f;
    return u >= box[0] && u <= box[2] && v >= box[1] && v <= box[3];
  } catch { return false; }
}
