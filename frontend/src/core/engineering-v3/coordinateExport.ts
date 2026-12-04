import type {EngineeringModel} from './engineering';
import {generateXmlBuilderCoordinateTsv,generatePipelineCoordinateCsv} from '../pipeline-geometry/pipelineCoordinateExport';
import type {PipelineCoordinateRow} from '../pipeline-geometry/types';
/** Project solved coordinates, not sheet distances, through the existing export codecs.
 * Branch each route separately until an ordered connected stress-model traversal is supplied.
 * Preserve incomplete nodes in the accompanying editable JSON rather than inventing elevation. */
export function exportV3Coordinates(model:EngineeringModel){
 const rows:PipelineCoordinateRow[]=[],missing:string[]=[];
 const components=new Map(model.components.filter(c=>c.routeIds.length===1).map(c=>[c.routeIds[0],c]));
 const graph=model.topology.graph,nodes=new Map(graph.nodes.map(n=>[n.id,n]));
 let nodeNumber=100;
 const pageNumber=model.result.acquired.input.region.pageNumber;
 for(const edge of graph.edges){
  const c=components.get(edge.routeId);
  const a=model.solved.coordinates[edge.start],b=model.solved.coordinates[edge.end];
  if(!a||!b||![a.x,a.y,a.z,b.x,b.y,b.z].every(v=>typeof v==='number'&&Number.isFinite(v))){missing.push(edge.routeId);continue;}
  const branchName=(c?.attributes.lineTag??'V3')+'/R'+(rows.length/2+1);
  for(const [id,p,index] of [[edge.start,a,0],[edge.end,b,1]] as const){
   rows.push({branchName,nodeNumber,x:p.x!,y:p.y!,z:p.z!,pageNumber,annotationId:edge.routeId,segmentIndex:index,pdfPoint:nodes.get(id)?.point,...(index===0?{lengthToNextMm:Math.hypot(b.x!-a.x!,b.y!-a.y!,b.z!-a.z!)}:{})});
   nodeNumber+=10;
  }
 }
 return {rows,missing,tsv:generateXmlBuilderCoordinateTsv(rows),csv:generatePipelineCoordinateCsv(rows),partial:graph.nodes.map(n=>({id:n.id,point:n.point,physical:model.solved.coordinates[n.id]??{}}))};
}
