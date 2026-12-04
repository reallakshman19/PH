import {consolidateChordArcs} from './chordArcs';
import {discoverFittings} from './fittingDiscovery';
import {separateDrafting} from './drafting';
import {medialRoutes} from './medial';
import {extractPieces} from './geometry';
import {centerlines,pairBoundaries,rasterRoutes,reconcile} from './representation';
import type {AcquiredRegion,RegionProfile,RegionResult,Route,CurvePiece} from './contracts';

/** The acquisition snapshot is reusable when the representation or view profile changes. */
export function reconstructRegion(acquired:AcquiredRegion,profile:RegionProfile):RegionResult{
  const allPieces=extractPieces(acquired,profile),drafting=separateDrafting(acquired,allPieces,profile),eligible=allPieces.filter(p=>!drafting.has(p.id)),rect=acquired.input.region.rect;
  const fittings=discoverFittings(acquired,eligible,profile),pieces=consolidateChordArcs(eligible.filter(p=>!fittings.consumed.has(p.id)),profile);
  let routes:Route[]=[];
  if(profile.representation==='pipe-od')routes=pairBoundaries(pieces,profile,rect);
  else if(profile.representation==='centerline')routes=centerlines(pieces,profile);
  else if(profile.representation==='thick-line')routes=reconcile(centerlines(pieces,profile,true),pairBoundaries(pieces,profile,rect,true),profile.tolerancePt);
  else {
    routes=pairBoundaries(pieces.filter(x=>x.strokeWidth<profile.thickStrokePt),profile,rect);
    routes=reconcile(routes,pairBoundaries(pieces,profile,rect,true),profile.tolerancePt);
    const used=new Set(routes.flatMap(r=>r.sourceIds));
    const rest=pieces.filter(p=>!used.has(p.id));
    const thick=centerlines(rest,profile,true),thickIds=new Set(thick.flatMap(r=>r.sourceIds));
    routes=reconcile(routes,[...thick,...centerlines(rest.filter(p=>!thickIds.has(p.id)),profile)],profile.tolerancePt);
  }
  if(profile.representation==='thick-line'||profile.representation==='mixed'){
    const medial=medialRoutes(acquired.paths,pieces,profile,rect,routes);
    // Prefer analytic pairs where available; complex fallback routes fill uncovered geometry.
    routes=reconcile(routes,medial,Math.max(profile.tolerancePt,.5));
  }
  // Scanned OD uses traced boundaries, not one pipe per traced wall.
  const raster=rasterRoutes(acquired.raster);
  if(profile.representation==='pipe-od'){
    const rasterPieces:CurvePiece[]=raster.map(r=>({id:r.sourceIds[0],pathId:r.sourceIds[0],curve:r.curve,
      strokeWidth:0,style:'raster',paint:'stroke',closed:false,clipped:false,dashed:false}));
    routes=reconcile(routes,pairBoundaries(rasterPieces,profile,rect),profile.tolerancePt);
  }else routes=reconcile(routes,raster,profile.tolerancePt);
  routes.push(...fittings.routes);
  const used=new Set(routes.flatMap(r=>r.sourceIds));
  const remainingPathIds=[...new Set(allPieces.filter(p=>!used.has(p.id)||fittings.consumed.has(p.id)).map(p=>p.pathId))];
  const representedPaths=new Set(allPieces.map(p=>p.pathId));
  for(const path of acquired.paths)if(!representedPaths.has(path.id))remainingPathIds.push(path.id);
  const notes=[...acquired.notes];
  if(pieces.some(p=>p.clipped))notes.push('Source-clipped paths retained in the source scene.');
  if(profile.representation==='pipe-od'&&raster.some(r=>r.sourceIds.some(id=>!used.has(id))))notes.push('Unpaired raster boundaries remain in the acquisition snapshot.');
  return {acquired,profile,routes,remainingPathIds,draftingPathIds:[...new Set(allPieces.filter(p=>drafting.has(p.id)).map(p=>p.pathId))],notes};
}
