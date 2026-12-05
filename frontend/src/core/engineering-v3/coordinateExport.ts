import type {EngineeringModel} from './engineering';
import type {PathSegment} from '../engineering-canvas/curveIntersections';
import {curveLength,dist,pointAt} from './geometry';
import {generateXmlBuilderCoordinateTsv,generatePipelineCoordinateCsv} from '../pipeline-geometry/pipelineCoordinateExport';
import type {PipelineCoordinateRow} from '../pipeline-geometry/types';
function exactSegmentLength(curve:PathSegment):number{
  if(curve.kind==='ellipse'){
    const {rx,ry,sweep}=curve.ellipse;
    if(Math.abs(rx-ry)<=1e-6*Math.max(1,rx))return rx*Math.abs(sweep);
  }
  return curveLength(curve);
}
/** Project solved coordinates, not sheet distances, through the existing export codecs.
 * Reuse shared junction node numbers across connected edges and export true arc lengths.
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
  if(!a||!b||![a.x,a.y,a.z,b.x,b.y,b.z].every(v=>typeof v==='number'&&Number.isFinite(v))){missing.push(edge.routeId);continue;}
  const branchName=(c?.attributes.lineTag??'V3')+'/R'+(rows.length/2+1);
  const chordMm=Math.hypot(b.x!-a.x!,b.y!-a.y!,b.z!-a.z!);
  const route=routeById.get(edge.routeId);
  const spatialRoute=spatialById.get(edge.routeId);
  let lengthToNextMm=spatialRoute?.lengthMm;
  if(lengthToNextMm===undefined){
   if(route&&route.curve.kind!=='line'){
    const sheetChord=dist(pointAt(route.curve,0),pointAt(route.curve,1));
    const sheetArc=exactSegmentLength(route.curve);
    lengthToNextMm=sheetChord>1e-9?chordMm*(sheetArc/sheetChord):sheetArc;
   }else{
    lengthToNextMm=chordMm;
   }
  }
  for(const [id,p,index] of [[edge.start,a,0],[edge.end,b,1]] as const){
   rows.push({branchName,nodeNumber:nodeNumberFor(id),x:p.x!,y:p.y!,z:p.z!,pageNumber,annotationId:edge.routeId,segmentIndex:index,pdfPoint:nodes.get(id)?.point,...(index===0?{lengthToNextMm}:{})});
  }
 }
 return {rows,missing,tsv:generateXmlBuilderCoordinateTsv(rows),csv:generatePipelineCoordinateCsv(rows),partial:graph.nodes.map(n=>({id:n.id,point:n.point,physical:model.solved.coordinates[n.id]??{}}))};
}
