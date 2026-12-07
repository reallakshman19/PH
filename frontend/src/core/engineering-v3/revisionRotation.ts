import type {AffineMatrix2D,CadHarvestedPath,CadPathSubpath,Point2D} from '../cad-geometry/types';
import type {RegionProfile,Route} from './contracts';
import type {EditDocument} from './editing';
import type {EngineeringProjectArchive} from './projectArchive';
import type {WorkflowRotation} from '../macro/workflowProjectRotation';
import {pageRotationMatrix,mapRecognitionRect} from '../engineering-workspace/recognitionFrameTransform';
import {rotateEngineeringData} from '../engineering-workspace/revisionGeometry';
import {transformPoint,multiplyAffineMatrices} from '../cad-geometry/matrix';
import {transformEllipse} from '../engineering-canvas/analyticEllipse';
import {transformContent} from '../engineering-canvas/cadContent';
import {transformCurve} from './editingGeometry';

function rotateSubpath(sub:CadPathSubpath,m:AffineMatrix2D):CadPathSubpath{
  const p=(value:Point2D)=>transformPoint(value,m);
  return {...sub,points:sub.points.map(p),operations:sub.operations.map(op=>{
    if(op.type==='move'||op.type==='line')return {...op,point:p(op.point)};
    if(op.type==='curve')return {...op,p1:p(op.p1),p2:p(op.p2),p3:p(op.p3)};
    return {...op};
  })};
}
/** Page rotation transforms source clipping scopes as well as the ink.
 * Ordinary interactive CAD transforms intentionally leave source clips alone. */
function rotatePath(path:CadHarvestedPath,m:AffineMatrix2D):CadHarvestedPath{
  return {...path,subpaths:path.subpaths.map(sub=>rotateSubpath(sub,m)),
    ...(path.clips?{clips:path.clips.map(clip=>({...clip,subpaths:clip.subpaths.map(sub=>rotateSubpath(sub,m))}))}:{}),
    ...(path.analytic?{analytic:transformEllipse(path.analytic,m)}:{}),
    ...(path.content?{content:transformContent(path.content,m)}:{})};
}
function rotateRoute(route:Route,m:AffineMatrix2D):Route{
  const witness=route.schematicJunctions;
  return {...route,curve:transformCurve(route.curve,m),
    ...(witness?{schematicJunctions:[witness[0]?{...witness[0],point:transformPoint(witness[0].point,m)}:null,witness[1]?{...witness[1],point:transformPoint(witness[1].point,m)}:null] as const}:{})};
}
function rotateProfile(profile:RegionProfile,m:AffineMatrix2D):RegionProfile{
  return {...profile,excludedRects:profile.excludedRects?.map(rect=>mapRecognitionRect(rect,m)),
    excludedMasks:profile.excludedMasks?.map(mask=>({...mask,rect:mapRecognitionRect(mask.rect,m)}))};
}
/** Keep route and graph identities; transform sheet coordinates, not physical
 * plant coordinates, length overrides, attributes or material links. */
export function rotateV3Document(doc:EditDocument,r:WorkflowRotation,warnings:string[]):EditDocument|undefined{
  const {base,overlay,options}=doc,acq=base.acquired,region=acq.input.region;
  // Section-specific evidence and legacy schematic graph positions require a
  // separate mapping. Source-bound CAD deltas also need source-hash migration.
  if(base.section||options.schematicLegacy||Object.values(doc.cadEdits??{}).some(edit=>!edit.native)){
    warnings.push('Canvas V3 region '+region.name+' contains section, schematic or source-bound CAD evidence retained in its original revision.');return undefined;
  }
  const allRoutes=[...base.routes,...Object.values(overlay.replacements),...(overlay.retiredRoutes??[])];
  if(allRoutes.some(route=>route.sourceIntervals?.some(interval=>
    (interval.pageNumber!==undefined&&interval.pageNumber!==region.pageNumber)||(interval.pageId&&interval.pageId!==region.pageId)))
    ||[...acq.ocr,...acq.paths.flatMap(path=>path.content?[path.content]:[])].some(content=>content.source&&content.source.pageNumber!==region.pageNumber)
    ||[...(base.profile.excludedMasks??[]),...(doc.resolvedProfile?.engineeringProfile?.excludedMasks??[])].some(mask=>mask.pageId&&mask.pageId!==region.pageId)){
    warnings.push('Canvas V3 region '+region.name+' has cross-page source evidence retained in its original revision.');return undefined;
  }
  const m=pageRotationMatrix(r),p=(point:Point2D)=>transformPoint(point,m),direction=(v:Point2D)=>({x:m[0]*v.x+m[2]*v.y,y:m[1]*v.x+m[3]*v.y});
  const nextRegion=rotateEngineeringData({objects:[],calibrations:{},regions:[region]},[r],warnings).regions![0];
  // Keep group relationships on the region; group-level re-expression belongs
  // to the separate engineering recognition group transfer.
  const rotatedRegion={...nextRegion,recognition:nextRegion.recognition?{...nextRegion.recognition,groupId:region.recognition?.groupId,relatedRegionIds:region.recognition?.relatedRegionIds,parentRegionId:region.recognition?.parentRegionId}:undefined};
  const spatial=options.spatial,axes=spatial?.isoAxes;
  const angle=r.angle*Math.PI/180;
  const nextSpatial={...spatial,sheetOrigin:p(spatial?.sheetOrigin??region.rect),rotationRad:(spatial?.rotationRad??0)+angle,
    ...(axes?{isoAxes:{x:direction(axes.x),y:direction(axes.y),z:direction(axes.z)}}:{})};
  const nextCad=doc.cadEdits?Object.fromEntries(Object.entries(doc.cadEdits).map(([id,edit])=>{
    const matrix=multiplyAffineMatrices(multiplyAffineMatrices(edit.transform??[1,0,0,1,0,0],[1,0,0,1,edit.x,edit.y]),m);
    return [id,{...edit,x:0,y:0,transform:matrix}];
  })):undefined;
  return {...doc,base:{...base,profile:rotateProfile(base.profile,m),routes:base.routes.map(route=>rotateRoute(route,m)),
    acquired:{...acq,input:{...acq.input,region:rotatedRegion},paths:acq.paths.map(path=>rotatePath(path,m)),
      text:acq.text.map(text=>({...text,...mapRecognitionRect(text,m),angleRad:text.angleRad+angle})),
      ocr:acq.ocr.map(content=>transformContent(content,m)),raster:acq.raster.map(trace=>({...trace,points:trace.points.map(p)}))}},
    resolvedProfile:doc.resolvedProfile?{...doc.resolvedProfile,engineeringProfile:doc.resolvedProfile.engineeringProfile?rotateProfile(doc.resolvedProfile.engineeringProfile,m):undefined}:undefined,
    overlay:{...overlay,replacements:Object.fromEntries(Object.entries(overlay.replacements).map(([id,route])=>[id,rotateRoute(route,m)])),retiredRoutes:overlay.retiredRoutes?.map(route=>rotateRoute(route,m))},
    options:{...options,spatial:nextSpatial,topology:options.topology?{...options.topology,branchConnections:options.topology.branchConnections?.map(branch=>({...branch,point:p(branch.point)}))}:undefined},
    cadEdits:nextCad};
}
export function rotateV3Archive(archive:EngineeringProjectArchive|undefined,rotations:readonly WorkflowRotation[],warnings:string[]):EngineeringProjectArchive|undefined{
  if(!archive)return undefined;
  const byPage=new Map(rotations.map(r=>[r.pageIndex,r]));
  return {...archive,regions:archive.regions.flatMap(row=>{
    const {region,revision}=row.document.base.acquired.input,r=byPage.get(region.pageNumber-1);
    if(!r)return [row];
    try{
      const doc=rotateV3Document(row.document,r,warnings);
      if(!doc)return [];
      return [{key:JSON.stringify([revision,region.id,doc.base.acquired.input.region.rect]),document:doc}];
    }catch(error){warnings.push('Canvas V3 region '+region.name+' rotation unavailable; original retained: '+String(error));return [];}
  })};
}
