import type {PdfAnnotation,ScaleCalibration,Point2D} from '../annotations/types';
import type {NativePathEntity} from './pathScene';
import type {SceneRect} from '../cad-geometry/sourceScene';
import {insidePlan} from '../scaled-plan/planCalibration';
import {previewNtsJoins} from '../pipe-join/ntsJoin';
import {guidedNtsIssue} from '../engineering-workspace/guidedPipePreview';
import type {SourceRegion} from '../engineering-workspace/sourceRegions';

function vertices(entity:NativePathEntity,scope:SceneRect):{points:Point2D[];closed:boolean}{
  const {renderShape:s,dx,dy}=entity;
  if(s.content||s.analytic||s.clips?.length||s.paintingOp!=='stroke'||s.dashArray?.some(n=>n>0))
    throw Error('Select complete, unclipped solid straight linework.');
  const painted=s.subpaths.filter(p=>p.operations.some(op=>op.type!=='move'));
  if(painted.length!==1)throw Error('Select one continuous straight path.');
  const sub=painted[0];
  if(sub.operations[0]?.type!=='move'||sub.operations.some((op,i)=>i>0&&op.type!=='line'&&op.type!=='close'))
    throw Error('Curved or compound geometry is not a straight pipe centerline.');
  const points=sub.operations.flatMap(op=>op.type==='move'||op.type==='line'?[{x:op.point.x+dx,y:op.point.y+dy}]:[]);
  if(points.length<2||points.some(p=>!insidePlan(p,scope)))throw Error('Geometry crosses the source region.');
  if(points.some((p,i)=>i>0&&Math.hypot(p.x-points[i-1].x,p.y-points[i-1].y)<1e-7))
    throw Error('Geometry contains a zero-length segment.');
  return {points,closed:sub.isClosed};
}
function annotation(entity:NativePathEntity,scope:SceneRect,pageNumber:number,pipe:boolean):PdfAnnotation{
  const {points,closed}=vertices(entity,scope);
  if(pipe&&(closed||Math.hypot(points[0].x-points.at(-1)!.x,points[0].y-points.at(-1)!.y)<1e-7))throw Error('Use open centerlines for pipe runs.');
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y),x=Math.min(...xs),y=Math.min(...ys);
  return {id:entity.shape.id,type:pipe?'perimeter-takeoff':closed?'shape-polygon':'line',
    pageNumber,createdAt:0,updatedAt:0,rect:{x,y,width:Math.max(...xs)-x,height:Math.max(...ys)-y},
    data:{coordinateSpace:'page',points:points.flatMap(p=>[p.x,p.y]),importedFromPdfVector:!pipe,isPipeRun:pipe,
      cadSourcePathId:entity.shape.id,cadLayerName:entity.renderShape.layerName}};
}
/** NTS review is explicitly scoped to selected geometry; never publish it as measured pipe. */
export function reviewNativeNts(entities:readonly NativePathEntity[],region:SourceRegion,limitMm:number){
  const issue=guidedNtsIssue(region);if(issue)throw Error(issue);
  const lines:PdfAnnotation[]=[];let unsupported=0;
  for(const entity of entities){try{lines.push(annotation(entity,region.rect,region.pageNumber,true));}catch{unsupported++;}}
  return {...previewNtsJoins(lines,region.pageNumber,limitMm,null,[]),unsupported,count:lines.length};
}
export function nativeEngineeringSnapshot(entity:NativePathEntity,scope:SceneRect,pageNumber:number,
  tag:string,pipe?:{calibration:ScaleCalibration;boreMm:number;elevationZ:number}):PdfAnnotation{
  const name=tag.trim();
  if(!name||name.length>160)throw Error('Enter an explicit material or line tag.');
  const result=annotation(entity,scope,pageNumber,Boolean(pipe));
  result.data.branchName=name;
  if(pipe){
    const {calibration,boreMm,elevationZ}=pipe;
    if(!(Number.isFinite(calibration.scaleRatio)&&calibration.scaleRatio>0&&Number.isFinite(boreMm)&&boreMm>0&&Number.isFinite(elevationZ)))
      throw Error('Supply calibrated scale, positive bore and explicit elevation.');
    Object.assign(result.data,{boreMm,elevationZ,routingMode:'plan',dimensionScale:calibration.scaleRatio,
      dimensionUnit:calibration.unit,dimensionPrecision:calibration.precision});
  }
  return result;
}
