import type {EngineeringModel} from './engineering';
import type {PathSegment} from '../engineering-canvas/curveIntersections';
import {curveLength,pointAt} from './geometry';
import type {PartialPoint3} from './spatial';
import {generateXmlBuilderCoordinateTsv,generatePipelineCoordinateCsv} from '../pipeline-geometry/pipelineCoordinateExport';
import type {PipelineCoordinateRow} from '../pipeline-geometry/types';
function sheetCurveLength(curve:PathSegment):number{
  if(curve.kind==='ellipse'){
    const {rx,ry,sweep}=curve.ellipse;
    if(Math.abs(rx-ry)<=1e-6*Math.max(1,rx))return rx*Math.abs(sweep);
  }
  return curveLength(curve);
}
type Point3=Required<PartialPoint3>;
const complete=(p:PartialPoint3|undefined):p is Point3=>
 !!p&&[p.x,p.y,p.z].every(v=>typeof v==='number'&&Number.isFinite(v));
const positive=(length:number|undefined):length is number=>
 length!==undefined&&Number.isFinite(length)&&length>0;

/** An explicit calibrated plane is the only safe sheet-to-model transform for curves. */
function calibratedCurveLength(model:EngineeringModel,curve:PathSegment,delta:Point3):number|undefined{
 const {profile}=model.result;
 const basis=model.spatial.planeBasis;
 if(!basis||!positive(basis.mmPerPt)||profile.scale!=='scaled'||!['plan','elevation'].includes(profile.view))return;
 const from=pointAt(curve,0),to=pointAt(curve,1),dx=to.x-from.x,dy=to.y-from.y;
 // A different XYZ chord (including out-of-plane rise) does not define the true curve.
 const residual=Math.hypot(...(['x','y','z'] as const).map(axis=>delta[axis]-basis.x[axis]*dx-basis.y[axis]*dy));
 if(!Number.isFinite(residual)||residual>.01)return;
 const mm=sheetCurveLength(curve)*basis.mmPerPt;
 return positive(mm)?mm:undefined;
}

/** Project solved coordinates, not sheet distances, through the existing export codecs.
 * Reuse junction numbers. Omit unknown physical lengths without discarding valid XYZ.
 * Preserve incomplete nodes in the accompanying editable JSON rather than inventing elevation. */
export function exportV3Coordinates(model:EngineeringModel){
 const rows:PipelineCoordinateRow[]=[],missing:string[]=[];
 const components=new Map(model.components.filter(c=>c.routeIds.length===1).map(c=>[c.routeIds[0],c]));
 const routeById=new Map(model.result.routes.map(r=>[r.id,r]));
 const spatialById=new Map(model.spatial.routes.map(r=>[r.routeId,r]));
 const graph=model.topology.graph,nodes=new Map(graph.nodes.map(n=>[n.id,n]));
 const nodeNumbers=new Map<string,number>();
 let nextNodeNumber=100;
 const nodeNumberFor=(nodeId:string)=>{
  let num=nodeNumbers.get(nodeId);
  if(num===undefined){num=nextNodeNumber;nodeNumbers.set(nodeId,num);nextNodeNumber+=10;}
  return num;
 };
 const pageNumber=model.result.acquired.input.region.pageNumber;
 for(const edge of graph.edges){
  const c=components.get(edge.routeId);
  const a=model.solved.coordinates[edge.start],b=model.solved.coordinates[edge.end];
  if(!complete(a)||!complete(b)){missing.push(edge.routeId);continue;}
  const branchName=(c?.attributes.lineTag??'V3')+'/R'+(rows.length/2+1);
  const delta={x:b.x-a.x,y:b.y-a.y,z:b.z-a.z};
  const route=routeById.get(edge.routeId);
  const spatialLengthMm=spatialById.get(edge.routeId)?.lengthMm;
  let lengthToNextMm=positive(spatialLengthMm)?spatialLengthMm:undefined;
  if(lengthToNextMm===undefined&&route?.curve.kind==='line'){
   const distance=Math.hypot(delta.x,delta.y,delta.z);
   if(positive(distance))lengthToNextMm=distance;
  }else if(lengthToNextMm===undefined&&route){
   const bend=c&&model.physicalElbows[c.id];
   const elbowLength=bend?bend.radiusMm*bend.angleRad:undefined;
   lengthToNextMm=positive(elbowLength)?elbowLength:calibratedCurveLength(model,route.curve,delta);
  }
  for(const [id,p,index] of [[edge.start,a,0],[edge.end,b,1]] as const){
   rows.push({branchName,nodeNumber:nodeNumberFor(id),x:p.x,y:p.y,z:p.z,pageNumber,annotationId:edge.routeId,segmentIndex:index,pdfPoint:nodes.get(id)?.point,...(index===0&&lengthToNextMm!==undefined?{lengthToNextMm}:{})});
  }
 }
 return {rows,missing,tsv:generateXmlBuilderCoordinateTsv(rows),csv:generatePipelineCoordinateCsv(rows),partial:graph.nodes.map(n=>({id:n.id,point:n.point,physical:model.solved.coordinates[n.id]??{}}))};
}
