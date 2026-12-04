import type { AffineMatrix2D, CadPathSubpath, Point2D } from '../cad-geometry/types';
import type { SourceScenePath } from '../cad-geometry/sourceScene';
import { multiplyAffineMatrices, transformPoint, IDENTITY_MATRIX } from '../cad-geometry/matrix';
import { transformContent,contentEnvelope } from './cadContent';
import { transformEllipse, ellipseSubpath } from './analyticEllipse';
import { expandBounds, pathGeometryBounds, pathPaintBounds } from './pathBounds';

export type PathTransformCommand =
  | { type: 'rotate'; degrees: number }
  | { type: 'scale'; factor: number }
  | { type: 'mirror'; axis: 'x' | 'y' };

export function isPathTransform(value: unknown): value is AffineMatrix2D {
  if (!Array.isArray(value) || value.length !== 6 ||
      !value.every(n => typeof n === 'number' && Number.isFinite(n))) return false;
  const [a,b,c,d] = value;
  const u = Math.hypot(a,b), v = Math.hypot(c,d);
  if (!(u > 0 && Number.isFinite(u) && v > 0 && Number.isFinite(v))) return false;
  // Similarity/reflection only: a scalar stroke width remains meaningful.
  return Math.abs(u-v) <= Math.max(u,v)*1e-10 &&
    Math.abs((a/u)*(c/v)+(b/u)*(d/v)) <= 1e-10;
}

export function samePathTransform(a?: AffineMatrix2D,b?: AffineMatrix2D): boolean {
  return a === b || Boolean(a && b && a.every((v,i)=>v===b[i]));
}

/** Apply an intentional drawing operation around an explicit world pivot. */
export function composePathTransform(
  previous: AffineMatrix2D | undefined,
  pivot: Point2D,
  command: PathTransformCommand,
): AffineMatrix2D {
  let a:number,b:number,c:number,d:number;
  if (command.type === 'rotate') {
    if (!Number.isFinite(command.degrees)) throw new Error('Enter a finite rotation angle.');
    const angle = (command.degrees % 360) * Math.PI / 180;
    a=d=Math.cos(angle); b=Math.sin(angle); c=-b;
  } else if (command.type === 'scale') {
    if (!(command.factor > 0 && Number.isFinite(command.factor))) throw new Error('Enter a positive scale factor.');
    a=d=command.factor; b=c=0;
  } else {
    a=command.axis==='x'?1:-1; d=command.axis==='x'?-1:1; b=c=0;
  }
  const around:AffineMatrix2D=[a,b,c,d,pivot.x-a*pivot.x-c*pivot.y,pivot.y-b*pivot.x-d*pivot.y];
  const result=multiplyAffineMatrices(previous??IDENTITY_MATRIX,around);
  if (!isPathTransform(result)) throw new Error('The resulting geometry transformation is not finite.');
  return result;
}

function transformSubpath(sub:CadPathSubpath,m:AffineMatrix2D):CadPathSubpath {
  const point=(p:Point2D)=>transformPoint(p,m);
  return {
    ...sub,points:sub.points.map(point),
    operations:sub.operations.map(op=>{
      if(op.type==='move'||op.type==='line')return {...op,point:point(op.point)};
      if(op.type==='curve')return {...op,p1:point(op.p1),p2:point(op.p2),p3:point(op.p3)};
      return {...op};
    }),
  };
}

/** New editable geometry; the source path and source-page clip remain unchanged. */
export function transformNativePath(shape:SourceScenePath,m:AffineMatrix2D):SourceScenePath {
  const scale=Math.hypot(m[0],m[1]);
  const analytic=shape.analytic?transformEllipse(shape.analytic,m):undefined;
  const content=shape.content?transformContent(shape.content,m):undefined;
  const next:SourceScenePath={
    ...shape,
    subpaths:content?[contentEnvelope(content)]:analytic?[ellipseSubpath(analytic)]:shape.subpaths.map(sub=>transformSubpath(sub,m)),
    ...(content?{content}:{}),
    ...(analytic?{analytic}:{}),
    strokeWidth:shape.strokeWidth*scale,
    ...(shape.dashArray?{dashArray:shape.dashArray.map(n=>n*scale)}:{}),
    ...(shape.dashPhase!==undefined?{dashPhase:shape.dashPhase*scale}:{}),
  };
  const geometry=pathGeometryBounds(next);
  const painted=pathPaintBounds(next,geometry);
  if (!geometry || !painted || ![painted.x,painted.y,painted.width,painted.height,next.strokeWidth].every(Number.isFinite))
    throw new Error('The resulting path geometry is outside finite numeric range.');
  const pad=Math.max(.5,next.strokeWidth*2);
  const cushion=expandBounds(geometry,pad);
  const x=Math.min(painted.x,cushion.x),y=Math.min(painted.y,cushion.y);
  next.bounds={x,y,width:Math.max(painted.x+painted.width,cushion.x+cushion.width)-x,
    height:Math.max(painted.y+painted.height,cushion.y+cushion.height)-y};
  return next;
}
