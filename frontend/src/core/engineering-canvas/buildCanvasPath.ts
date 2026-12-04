import type {SourceScenePath} from '../cad-geometry/sourceScene';

export function buildPath(shape: Pick<SourceScenePath, 'subpaths'|'analytic'>, dx: number, dy: number) {
  const path = new Path2D();
  if(shape.analytic){
    const e=shape.analytic;
    path.ellipse(e.center.x+dx,e.center.y+dy,e.rx,e.ry,e.rotation,e.start,e.start+e.sweep,e.sweep<0);
    if(Math.abs(e.sweep)>=2*Math.PI-1e-12)path.closePath();
    return path;
  }
  for (const sub of shape.subpaths) for (const op of sub.operations) {
    switch (op.type) {
      case 'move': path.moveTo(op.point.x + dx, op.point.y + dy); break;
      case 'line': path.lineTo(op.point.x + dx, op.point.y + dy); break;
      case 'curve': path.bezierCurveTo(op.p1.x+dx, op.p1.y+dy, op.p2.x+dx, op.p2.y+dy, op.p3.x+dx, op.p3.y+dy); break;
      case 'close': path.closePath(); break;
    }
  }
  return path;
}

