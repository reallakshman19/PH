import type { CadHarvestedPath, CadPathSubpath, Point2D } from '../cad-geometry/types';
import type { SourceScenePath } from '../cad-geometry/sourceScene';
import { parseCadContent,contentEnvelope,type CadContent } from './cadContent';
import { circleArc, ellipseSubpath, parseAnalyticEllipse, TAU } from './analyticEllipse';
import { expandBounds, pathGeometryBounds, pathPaintBounds } from './pathBounds';

type Operation = CadPathSubpath['operations'][number];
export type NativePathData = Omit<CadHarvestedPath,'id'|'clips'>;
export type DraftKind = 'line'|'polyline'|'rectangle'|'circle'|'ellipse'|'arc';
export const NATIVE_ID = /^cad-local-path-(\d+)-[a-f0-9]{32}$/;
export function nativePathId(page:number):string {
  return `cad-local-path-${page}-${crypto.randomUUID().replaceAll('-','')}`;
}
function record(value:unknown):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value)) throw new Error('Invalid native CAD geometry.');
  return value as Record<string,unknown>;
}
function point(value:unknown):Point2D {
  const p=record(value);
  if(typeof p.x!=='number'||typeof p.y!=='number'||!Number.isFinite(p.x)||!Number.isFinite(p.y))
    throw new Error('Invalid CAD point.');
  return {x:p.x,y:p.y};
}
function subpath(operations:Operation[]):CadPathSubpath {
  const points:Point2D[]=[];
  for(const op of operations){
    if(op.type==='move'||op.type==='line')points.push(op.point);
    else if(op.type==='curve')points.push(op.p1,op.p2,op.p3);
  }
  return {operations,points,isClosed:operations.at(-1)?.type==='close'};
}
function number(value:unknown,fallback:number,min:number,max=Infinity):number {
  if(value===undefined)return fallback;
  if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max)throw Error('Invalid CAD paint value.');
  return value;
}
function color(value:unknown):string|undefined {
  if(value===undefined)return undefined;
  if(typeof value!=='string'||!/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(value))throw Error('Invalid CAD color.');
  return value;
}
/** Reconstruct canonical operations from untrusted project JSON; never trust stored bounds. */
export function parseNativePathData(value:unknown):NativePathData {
  const row=record(value),paint=row.paintingOp;
  if(paint!=='stroke'&&paint!=='fill'&&paint!=='fill-even-odd'&&paint!=='fill-and-stroke'&&paint!=='fill-and-stroke-even-odd')throw Error('Invalid CAD painting operation.');
  if(!Array.isArray(row.subpaths)||!row.subpaths.length)throw Error('Missing CAD subpaths.');
  const subpaths=row.subpaths.map(raw=>{
    const sub=record(raw);
    if(!Array.isArray(sub.operations)||sub.operations.length<2)throw Error('Missing CAD operations.');
    const rawOps=sub.operations;
    const ops:Operation[]=rawOps.map((item,index)=>{
      const op=record(item);
      if(index===0&&op.type!=='move')throw Error('CAD subpath must start with move.');
      if(op.type==='move'&&index===0)return {type:'move',point:point(op.point)};
      if(op.type==='line')return {type:'line',point:point(op.point)};
      if(op.type==='curve')return {type:'curve',p1:point(op.p1),p2:point(op.p2),p3:point(op.p3)};
      if(op.type==='close'&&index===rawOps.length-1)return {type:'close'};
      throw Error('Invalid CAD operation.');
    });
    return subpath(ops);
  });
  const data:NativePathData={subpaths,paintingOp:paint,strokeWidth:number(row.strokeWidth,1,0)};
  const stroke=color(row.strokeColor),fill=color(row.fillColor);
  if(stroke!==undefined)data.strokeColor=stroke;
  if(fill!==undefined)data.fillColor=fill;
  if(row.layerName!==undefined){
    if(typeof row.layerName!=='string')throw Error('Invalid CAD layer.');
    data.layerName=row.layerName;
  }
  if(row.lineCap!==undefined){
    if(row.lineCap!=='butt'&&row.lineCap!=='round'&&row.lineCap!=='square')throw Error('Invalid CAD line cap.');
    data.lineCap=row.lineCap;
  }
  if(row.lineJoin!==undefined){
    if(row.lineJoin!=='miter'&&row.lineJoin!=='round'&&row.lineJoin!=='bevel')throw Error('Invalid CAD line join.');
    data.lineJoin=row.lineJoin;
  }
  if(row.miterLimit!==undefined)data.miterLimit=number(row.miterLimit,10,1);
  if(row.strokeAlpha!==undefined)data.strokeAlpha=number(row.strokeAlpha,1,0,1);
  if(row.fillAlpha!==undefined)data.fillAlpha=number(row.fillAlpha,1,0,1);
  if(row.dashArray!==undefined){
    if(!Array.isArray(row.dashArray))throw Error('Invalid CAD dash pattern.');
    data.dashArray=row.dashArray.map(v=>number(v,0,0));
  }
  if(row.dashPhase!==undefined)data.dashPhase=number(row.dashPhase,0,-Infinity);
  if(row.content!==undefined){
    if(row.analytic!==undefined)throw Error('Content cannot also be an analytic path.');
    return nativeContentPath(parseCadContent(row.content),data.layerName);
  }
  if(row.analytic!==undefined){
    data.analytic=parseAnalyticEllipse(row.analytic);
    data.subpaths=[ellipseSubpath(data.analytic)];
  }
  return data;
}

export function nativeContentPath(content:CadContent,layerName?:string):NativePathData{
  return {content:parseCadContent(content),subpaths:[contentEnvelope(content)],paintingOp:'fill',strokeWidth:0,layerName};
}

export function materializeNativePath(id:string,data:NativePathData):SourceScenePath {
  const geometry=pathGeometryBounds(data),paint=pathPaintBounds({...data,id},geometry);
  if(!geometry||!paint)throw Error('Invalid native CAD bounds.');
  const cushion=expandBounds(geometry,Math.max(.5,data.strokeWidth*2));
  const x=Math.min(paint.x,cushion.x),y=Math.min(paint.y,cushion.y);
  const bounds={x,y,width:Math.max(paint.x+paint.width,cushion.x+cushion.width)-x,
    height:Math.max(paint.y+paint.height,cushion.y+cushion.height)-y};
  if(!Object.values(bounds).every(Number.isFinite))throw Error('Non-finite native CAD bounds.');
  return {...data,id,bounds};
}

/** Native paths are independent of source clip scopes. Analytic geometry retains a cubic compatibility projection. */
export function draftNativePath(kind:DraftKind,raw:readonly Point2D[],layerName?:string):NativePathData {
  const points=raw.map(point);
  if(points.length<2)throw Error('Select at least two distinct points.');
  const a=points[0],b=points[1];
  if(kind==='arc'){
    if(points.length!==3)throw Error('Select arc center, start and end direction.');
    const analytic=circleArc(a,b,points[2]);
    return {paintingOp:'stroke',strokeWidth:1,strokeColor:'#111111',layerName,analytic,subpaths:[ellipseSubpath(analytic)]};
  }
  if(kind!=='polyline'&&points.length!==2)throw Error('Select exactly two points.');
  if(kind==='line'||kind==='polyline'){
    if(!points.some(p=>p.x!==a.x||p.y!==a.y))throw Error('Select distinct points.');
    return {paintingOp:'stroke',strokeWidth:1,strokeColor:'#111111',layerName,
      subpaths:[subpath([{type:'move',point:a},...points.slice(1).map(p=>({type:'line' as const,point:p}))])]};
  }
  let ops:Operation[];
  if(kind==='rectangle'){
    if(a.x===b.x||a.y===b.y)throw Error('Rectangle requires nonzero width and height.');
    ops=[{type:'move',point:a},{type:'line',point:{x:b.x,y:a.y}},
      {type:'line',point:b},{type:'line',point:{x:a.x,y:b.y}},{type:'close'}];
  }else{
    const rx=kind==='circle'?Math.hypot(b.x-a.x,b.y-a.y):Math.abs(b.x-a.x);
    const ry=kind==='circle'?rx:Math.abs(b.y-a.y);
    if(!(rx>0&&ry>0))throw Error('Radius must be positive.');
    const analytic=parseAnalyticEllipse({center:a,rx,ry,rotation:0,start:0,sweep:TAU});
    return {paintingOp:'stroke',strokeWidth:1,strokeColor:'#111111',layerName,analytic,subpaths:[ellipseSubpath(analytic)]};
  }
  return {paintingOp:'stroke',strokeWidth:1,strokeColor:'#111111',layerName,subpaths:[subpath(ops)]};
}

export function copyNativeGeometry(shape:SourceScenePath):NativePathData {
  return parseNativePathData(shape);
}

export interface NativeControlPoint {
  subpath:number;
  operation:number;
  slot:'point'|'p1'|'p2'|'p3';
  point:Point2D;
}

/** Handles use actual stored native coordinates, not sampled chords. */
export function nativeControlPoints(data:NativePathData):NativeControlPoint[] {
  const result:NativeControlPoint[]=[];
  if(data.content)return result;
  data.subpaths.forEach((sub,subpath)=>sub.operations.forEach((op,operation)=>{
    if(op.type==='move'||op.type==='line')result.push({subpath,operation,slot:'point',point:op.point});
    else if(op.type==='curve')for(const slot of ['p1','p2','p3'] as const)
      result.push({subpath,operation,slot,point:op[slot]});
  }));
  return result;
}

export function modifyNativeControlPoint(data:NativePathData,handle:NativeControlPoint,next:Point2D):NativePathData {
  if(data.content)throw Error('Edit content rather than its selection envelope.');
  const p=point(next);
  const sub=data.subpaths[handle.subpath],op=sub?.operations[handle.operation];
  if(!op||!((op.type==='move'||op.type==='line')&&handle.slot==='point'||
    op.type==='curve'&&handle.slot!=='point'))throw Error('The selected CAD point no longer exists.');
  const replacement={...op,[handle.slot]:p} as Operation;
  const subpaths=data.subpaths.map((s,index)=>index===handle.subpath
    ? subpath(s.operations.map((item,i)=>i===handle.operation?replacement:item)) : s);
  // Direct control-point editing explicitly converts analytic geometry to a free cubic path.
  const nextData={...data,subpaths};
  delete nextData.analytic;
  return nextData;
}
