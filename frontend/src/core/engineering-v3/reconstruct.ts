import {schematicRoutes} from './schematic';
import {selectPipeStrokeFamily,consolidateStraightRoutes,splitUniqueBranches} from './network';
import {consolidateChordArcs} from './chordArcs';
import {discoverFittings} from './fittingDiscovery';
import {separateDrafting} from './drafting';
import {medialRoutes} from './medial';
import {activeExclusionRects,excludeBoxesFromCurve,extractPieces} from './geometry';
import {centerlines,pairBoundaries,rasterRoutes,reconcile} from './representation';
import type {AcquiredRegion,RegionProfile,RegionResult,Route,CurvePiece} from './contracts';

/** The acquisition snapshot is reusable when the representation or view profile changes. */
export function reconstructRegion(acquired:AcquiredRegion,profile:RegionProfile):RegionResult{
  if(profile.purpose==='exclusion'||profile.purpose==='material-table'||profile.purpose==='text-notes'||profile.purpose==='drawing-metadata'||profile.purpose==='general-cad'||profile.purpose==='unknown'||profile.purpose==='structural'||profile.purpose==='equipment'){
    const note=profile.purpose==='exclusion'
      ?'Exclusion region: omitted from engineering recognition; original source geometry preserved.'
      :profile.purpose==='material-table'
      ?'Material table region: processed through OCR table extraction without pipe reconstruction.'
      :profile.purpose==='text-notes'||profile.purpose==='drawing-metadata'
      ?'Text/metadata region: processed through text extraction without pipe reconstruction.'
      :profile.purpose==='structural'||profile.purpose==='equipment'
      ?'Unsupported structural/equipment recognition scope: native source geometry preserved; no engineering components inferred.'
      :'General CAD mode: native source geometry retained without piping reconstruction.';
    return {acquired,profile,routes:[],remainingPathIds:acquired.paths.map(p=>p.id),notes:[...acquired.notes,note]};
  }
  const allPieces=extractPieces(acquired,profile),drafting=separateDrafting(acquired,allPieces,profile),eligible=allPieces.filter(p=>!drafting.has(p.id)),rect=acquired.input.region.rect;
  if(profile.view==='schematic'){
    const routes=schematicRoutes(eligible,profile),used=new Set(routes.flatMap(r=>r.sourceIds));
    const represented=new Set(allPieces.filter(p=>used.has(p.id)).map(p=>p.pathId)),remaining=new Set(allPieces.filter(p=>!used.has(p.id)).map(p=>p.pathId));
    return {acquired,profile,routes,remainingPathIds:acquired.paths.filter(p=>!represented.has(p.id)||remaining.has(p.id)).map(p=>p.id),draftingPathIds:[...new Set(allPieces.filter(p=>drafting.has(p.id)).map(p=>p.pathId))],notes:[...acquired.notes,'Schematic interpretation: process/signal connectivity is logical; no physical pipe lengths or 3D are inferred.']};
  }
  const focused=selectPipeStrokeFamily(eligible,profile);
  const pipePieces=focused?.pieces??(profile.representation==='thick-line'?eligible.filter(p=>p.strokeWidth>=profile.thickStrokePt):eligible);
  const fittings=discoverFittings(acquired,eligible,profile,pipePieces),pieces=consolidateChordArcs(eligible.filter(p=>!fittings.consumed.has(p.id)),profile);
  const unused=(p:CurvePiece,used:ReadonlySet<string>)=>!(p.memberIds??[p.id]).some(id=>used.has(id));
  let routes:Route[]=[];
  if(focused)routes=centerlines(pieces,profile,true);
  else if(profile.representation==='pipe-od')routes=pairBoundaries(pieces,profile,rect);
  else if(profile.representation==='centerline')routes=centerlines(pieces,profile);
  else if(profile.representation==='thick-line')routes=reconcile(centerlines(pieces,profile,true),pairBoundaries(pieces,profile,rect,true),profile.tolerancePt);
  else {
    routes=pairBoundaries(pieces.filter(x=>x.strokeWidth<profile.thickStrokePt),profile,rect);
    routes=reconcile(routes,pairBoundaries(pieces,profile,rect,true),profile.tolerancePt);
    const used=new Set(routes.flatMap(r=>r.sourceIds));
    const rest=pieces.filter(p=>unused(p,used));
    const thick=centerlines(rest,profile,true),thickIds=new Set(thick.flatMap(r=>r.sourceIds));
    routes=reconcile(routes,[...thick,...centerlines(rest.filter(p=>unused(p,thickIds)),profile)],profile.tolerancePt);
  }
  if(!focused&&(profile.representation==='thick-line'||profile.representation==='mixed')){
    const medial=medialRoutes(acquired.paths,pieces,profile,rect,routes);
    // Prefer analytic pairs where available; complex fallback routes fill uncovered geometry.
    routes=reconcile(routes,medial,Math.max(profile.tolerancePt,.5));
  }
  // Scanned OD uses traced boundaries, not one pipe per traced wall.
  let raster=rasterRoutes(acquired.raster.filter(t=>!(focused||profile.representation==='thick-line'&&pieces.some(p=>p.strokeWidth>=profile.thickStrokePt))||(t.graphicalWidthPt??0)>=profile.thickStrokePt));
  const exclusionRects=activeExclusionRects(profile);
  if(exclusionRects.length){
    raster=raster.flatMap(r=>excludeBoxesFromCurve(r.curve,exclusionRects).map((curve,i)=>({...r,id:i===0?r.id:JSON.stringify([r.id,'ex',i]),curve})));
  }
  if(profile.representation==='pipe-od'){
    const rasterPieces:CurvePiece[]=raster.map(r=>({id:r.sourceIds[0],pathId:r.sourceIds[0],curve:r.curve,
      strokeWidth:0,style:'raster',paint:'stroke',closed:false,clipped:false,dashed:false}));
    routes=reconcile(routes,pairBoundaries(rasterPieces,profile,rect),profile.tolerancePt);
  }else routes=reconcile(routes,raster,profile.tolerancePt);
  routes.push(...fittings.routes);
  if(focused||profile.representation==='thick-line')routes=consolidateStraightRoutes(routes,profile.tolerancePt);
  if(profile.connectBranches!==false&&(focused||profile.representation==='thick-line'))routes=splitUniqueBranches(routes,profile.tolerancePt);
  const used=new Set(routes.flatMap(r=>r.sourceIds));
  const remainingPathIds=[...new Set(allPieces.filter(p=>!used.has(p.id)||fittings.consumed.has(p.id)).map(p=>p.pathId))];
  const representedPaths=new Set(allPieces.map(p=>p.pathId));
  for(const path of acquired.paths)if(!representedPaths.has(path.id))remainingPathIds.push(path.id);
  const notes=[...acquired.notes];
  if(focused)notes.push('Mixed ISO: selected connected heavy-stroke pipe family; thinner source paths remain available in Native CAD. Use all stroke families to reconstruct them.');
  if(pieces.some(p=>p.clipped))notes.push('Source-clipped paths retained in the source scene.');
  if(profile.representation==='pipe-od'&&raster.some(r=>r.sourceIds.some(id=>!used.has(id))))notes.push('Unpaired raster boundaries remain in the acquisition snapshot.');
  return {acquired,profile,routes,remainingPathIds,draftingPathIds:[...new Set(allPieces.filter(p=>drafting.has(p.id)).map(p=>p.pathId))],notes};
}
