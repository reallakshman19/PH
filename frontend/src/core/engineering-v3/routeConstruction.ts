import {offsetNativePath,chamferNativeLines,filletNativeLines} from '../engineering-canvas/pathConstruction';
import {resizeLineEnd,resizeLineToBoundary} from '../engineering-canvas/pathOperations';
import {pathSegments,type PathSegment} from '../engineering-canvas/curveIntersections';
import type {NativePathData} from '../engineering-canvas/nativePaths';
import {routeToNativePath} from './canvasProjection';
import type {Route} from './contracts';
export type RouteConstruction =
 |{kind:'offset';distancePt:number}
 |{kind:'fillet'|'chamfer';distancePt:number}
 |{kind:'resize';end:'start'|'end';distancePt:number}
 |{kind:'trim'|'extend';end:'start'|'end'};
export interface ConstructionResult {replacements:{id:string;curve:PathSegment}[];additions:{curve:PathSegment;sourceRouteId:string}[]}
function geometry(route:Route):NativePathData{
  // Use the same native path contracts as CAD V2. Engineering attributes remain separate.
  const path=routeToNativePath(route);
  return {subpaths:path.subpaths,analytic:path.analytic,paintingOp:'stroke',strokeWidth:.7,strokeColor:path.strokeColor,layerName:path.layerName};
}
function single(data:NativePathData):PathSegment{
  const segments=pathSegments(data);
  if(segments.length!==1)throw Error('This operation returns a compound CAD path. Use Native CAD for compound geometry.');
  return segments[0];
}
export function constructRoutes(routes:readonly Route[],operation:RouteConstruction):ConstructionResult{
  const a=routes[0],b=routes[1];
  if(!a)throw Error('Select a route.');
  const A=geometry(a);
  switch(operation.kind){
    case 'offset':return {replacements:[],additions:[{curve:single(offsetNativePath(A,operation.distancePt)),sourceRouteId:a.id}]};
    case 'resize':return {replacements:[{id:a.id,curve:single(resizeLineEnd(A,operation.end,operation.distancePt))}],additions:[]};
    case 'trim':case 'extend':
      if(!b)throw Error('Select the target route, then Shift-click the boundary.');
      return {replacements:[{id:a.id,curve:single(resizeLineToBoundary(A,geometry(b),operation.end,operation.kind))}],additions:[]};
    case 'fillet':case 'chamfer':{
      if(!b)throw Error('Select two connected straight routes.');
      const parts=operation.kind==='fillet'?filletNativeLines(A,geometry(b),operation.distancePt):chamferNativeLines(A,geometry(b),operation.distancePt);
      return {replacements:[{id:a.id,curve:single(parts[0])},{id:b.id,curve:single(parts[1])}],additions:[{curve:single(parts[2]),sourceRouteId:a.id}]};
    }
  }
}
