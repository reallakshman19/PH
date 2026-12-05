import type {SourceScenePath,SceneRect} from '../cad-geometry/sourceScene';
import type {CadPathSubpath} from '../cad-geometry/types';
import {ellipseSubpath} from '../engineering-canvas/analyticEllipse';
import {pathGeometryBounds,expandBounds} from '../engineering-canvas/pathBounds';
import type {Route} from './contracts';
export function routeToNativePath(route:Route):SourceScenePath{
  const s=route.curve;
  let sub:CadPathSubpath;
  if(s.kind==='line')sub={points:[s.line.a,s.line.b],isClosed:false,operations:[{type:'move',point:s.line.a},{type:'line',point:s.line.b}]};
  else if(s.kind==='cubic'){const c=s.cubic;sub={points:[c.p0,c.p1,c.p2,c.p3],isClosed:false,operations:[{type:'move',point:c.p0},{type:'curve',p1:c.p1,p2:c.p2,p3:c.p3}]};}
  else sub=ellipseSubpath(s.ellipse);
  const path:SourceScenePath={id:route.id,subpaths:[sub],paintingOp:'stroke',strokeWidth:.7,strokeColor:'#0369a1',layerName:route.layer,bounds:{x:0,y:0,width:0,height:0},...(s.kind==='ellipse'?{analytic:s.ellipse}:{})};
  const bounds=pathGeometryBounds(path);
  if(bounds)path.bounds=expandBounds(bounds,1.5);
  return path;
}
export function extentForPaths(region:SceneRect,paths:readonly SourceScenePath[]):SceneRect{
  let x=region.x,y=region.y,r=x+region.width,b=y+region.height;
  for(const p of paths){x=Math.min(x,p.bounds.x);y=Math.min(y,p.bounds.y);r=Math.max(r,p.bounds.x+p.bounds.width);b=Math.max(b,p.bounds.y+p.bounds.height);}
  return {x,y,width:r-x,height:b-y};
}
