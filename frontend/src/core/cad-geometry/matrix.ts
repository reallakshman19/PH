import type { AffineMatrix2D, Point2D } from './types';

export const IDENTITY_MATRIX: AffineMatrix2D = [1, 0, 0, 1, 0, 0];

/**
 * Transforms a 2D point using an affine transformation matrix [a, b, c, d, e, f].
 * x' = a*x + c*y + e
 * y' = b*x + d*y + f
 */
export function transformPoint(point: Point2D, matrix: AffineMatrix2D): Point2D {
  return {
    x: matrix[0] * point.x + matrix[2] * point.y + matrix[4],
    y: matrix[1] * point.x + matrix[3] * point.y + matrix[5],
  };
}

/**
 * Multiplies two 2D affine transformation matrices: M = M1 * M2
 * Applying M to a point produces the same result as applying M1 then M2.
 * In PDF CTM semantics, when operator 'cm M' is executed:
 *   CTM_next = multiplyAffineMatrices(M, CTM_current)
 */
export function multiplyAffineMatrices(
  m1: AffineMatrix2D,
  m2: AffineMatrix2D,
): AffineMatrix2D {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

/**
 * Computes the inverse of a 2D affine transformation matrix.
 * Returns null if the matrix is degenerate (det == 0).
 */
export function invertAffineMatrix(m: AffineMatrix2D): AffineMatrix2D | null {
  if (!m.every(Number.isFinite)) return null;
  // Test conditioning relative to the linear part, not the absolute units.
  // A uniform micrometre-to-metre transform is small but not singular.
  const scale = Math.max(Math.abs(m[0]), Math.abs(m[1]), Math.abs(m[2]), Math.abs(m[3]));
  if (!(scale > 0)) return null;
  const [u,v,w,z] = m.slice(0,4).map(n => n / scale);
  const det = u*z-v*w;
  if (Math.abs(det) <= 1e-12) return null;
  const a = (z/det)/scale, b = (-v/det)/scale;
  const c = (-w/det)/scale, d = (u/det)/scale;
  const inverse: AffineMatrix2D = [a,b,c,d,-(a*m[4]+c*m[5]),-(b*m[4]+d*m[5])];
  return inverse.every(Number.isFinite) ? inverse : null;
}

/**
 * Creates a translation matrix.
 */
export function createTranslationMatrix(tx: number, ty: number): AffineMatrix2D {
  return [1, 0, 0, 1, tx, ty];
}

/**
 * Creates a scaling matrix.
 */
export function createScalingMatrix(sx: number, sy: number): AffineMatrix2D {
  return [sx, 0, 0, sy, 0, 0];
}

/**
 * Creates a rotation matrix (angle in radians).
 */
export function createRotationMatrix(angleRad: number): AffineMatrix2D {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  return [cos, sin, -sin, cos, 0, 0];
}

/** Apply a linear operation about a fixed pivot in the current drawing space. */
export function affineAroundPoint(linear: AffineMatrix2D, pivot: Point2D): AffineMatrix2D {
  const [a,b,c,d,e,f] = linear;
  return [a,b,c,d,pivot.x-a*pivot.x-c*pivot.y+e,pivot.y-b*pivot.x-d*pivot.y+f];
}

/** Bounds of all four transformed corners; not merely opposite corners. */
export function transformRectBounds(rect: {x:number;y:number;width:number;height:number}, matrix: AffineMatrix2D) {
  const points = [
    {x:rect.x,y:rect.y}, {x:rect.x+rect.width,y:rect.y},
    {x:rect.x,y:rect.y+rect.height}, {x:rect.x+rect.width,y:rect.y+rect.height},
  ].map(point => transformPoint(point,matrix));
  const x=Math.min(...points.map(p=>p.x)), y=Math.min(...points.map(p=>p.y));
  return {x,y,width:Math.max(...points.map(p=>p.x))-x,height:Math.max(...points.map(p=>p.y))-y};
}
