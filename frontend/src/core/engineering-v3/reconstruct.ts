import {recognizePipeSections} from './sectionRecognition';
import {schematicRoutes} from './schematic';
import {selectPipeStrokeFamily,consolidateStraightRoutes,splitUniqueBranches} from './network';
import {consolidateChordArcs} from './chordArcs';
import {consolidateFragmentedLines} from './boundaryChains';
import {discoverFittings} from './fittingDiscovery';
import {separateDrafting} from './drafting';
import {medialRoutes} from './medial';
import {activeExclusionRects,excludeBoxesFromCurve,extractPieces,projectCurveSubInterval,reconcileDuplicatePieces,sliceSourceIntervals} from './geometry';
import {centerlines,pairBoundaries,rasterRoutes,reconcile} from './representation';
import {reconcileRasterWithNative} from './rasterAttribution';
import type {AcquiredRegion,RegionProfile,RegionResult,Route,CurvePiece} from './contracts';

/** The acquisition snapshot is reusable when the representation or view profile changes. */
export function reconstructRegion(acquired:AcquiredRegion,profile:RegionProfile):RegionResult{
  if(profile.view==='section'){
    const section=profile.sectionCutConfirmed===true?recognizePipeSections(acquired,profile):undefined;
    const note=!section
      ?'Section selected. Identify this crop as a pipe cross-section from the source drawing to review outlines.'
      :section.candidates.length
        ?section.candidates.length+' concentric outline candidate(s); sheet geometry only, not a physical pipe measurement.'
        :'No supported concentric native outlines found in this section. Source geometry remains editable.';
    return {acquired,profile,section,routes:[],remainingPathIds:acquired.paths.map(p=>p.id),notes:[...acquired.notes,note]};
  }
  const assembly=profile.view==='assembly-section';
  if(!assembly&&(profile.purpose==='exclusion'||profile.purpose==='material-table'||profile.purpose==='text-notes'||profile.purpose==='drawing-metadata'||profile.purpose==='general-cad'||profile.purpose==='unknown'||profile.purpose==='structural'||profile.purpose==='equipment')){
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
  const rawPieces=extractPieces(acquired,profile);
  const allPieces=reconcileDuplicatePieces(rawPieces,profile.tolerancePt);
  const drafting=separateDrafting(acquired,allPieces,profile),eligible=allPieces.filter(p=>!drafting.has(p.id));
  const rect=acquired.input.region.rect;
  const pieceUsed=(p:CurvePiece,used:ReadonlySet<string>)=>(p.memberIds??[p.id]).some(id=>used.has(id));
  if(profile.view==='schematic'){
    const routes=schematicRoutes(eligible,profile,acquired,allPieces),used=new Set(routes.flatMap(r=>r.sourceIds));
    const represented=new Set(allPieces.filter(p=>pieceUsed(p,used)).map(p=>p.pathId));
    const remaining=new Set(rawPieces.filter(p=>!used.has(p.id)&&!represented.has(p.pathId)).map(p=>p.pathId));
    return {acquired,profile,routes,remainingPathIds:acquired.paths.filter(p=>!represented.has(p.id)||remaining.has(p.id)).map(p=>p.id),draftingPathIds:[...new Set(allPieces.filter(p=>drafting.has(p.id)).map(p=>p.pathId))],notes:[...acquired.notes,'Schematic interpretation: process/signal connectivity is logical; no physical pipe lengths or 3D are inferred.',...(acquired.raster.length?['Raster traces remain reference evidence; this schematic pass only reconstructs native routes.']:[])]};
  }
  // Cluster stroke families before merging collinear fragments so multi-segment chains
  // preserve plotter segmentation & length connectivity signals (C02.06 / C02.07).
  const rawFocused=assembly?undefined:selectPipeStrokeFamily(eligible,profile);
  const consolidated=consolidateFragmentedLines(eligible,profile);
  const focused=rawFocused
    ?{thresholdPt:rawFocused.thresholdPt,basis:rawFocused.basis,pieces:consolidated.filter(p=>p.strokeWidth>=rawFocused.thresholdPt&&p.paint.includes('stroke')&&!p.closed&&!p.clipped&&!p.dashed)}
    :undefined;
  const effectiveProfile:RegionProfile=focused?{...profile,thickStrokePt:focused.thresholdPt}:profile;
  const pipePieces=focused?.pieces??(profile.representation==='thick-line'?consolidated.filter(p=>p.strokeWidth>=effectiveProfile.thickStrokePt):consolidated);
  // Assembly sections share the orthographic line/outline machinery without
  // assuming that visible intersections or silhouettes are physical fittings.
  const fittings=assembly?null:discoverFittings(acquired,consolidated,effectiveProfile,pipePieces);
  const pieces=consolidateChordArcs(consolidated.filter(p=>!fittings?.consumed.has(p.id)),effectiveProfile);
  const unused=(p:CurvePiece,used:ReadonlySet<string>)=>!pieceUsed(p,used);
  let routes:Route[]=[];
  if(focused)routes=centerlines(pieces,effectiveProfile,true);
  else if(profile.representation==='pipe-od')routes=pairBoundaries(pieces,effectiveProfile,rect);
  else if(profile.representation==='centerline')routes=centerlines(pieces,effectiveProfile);
  else if(profile.representation==='thick-line')routes=reconcile(centerlines(pieces,effectiveProfile,true),pairBoundaries(pieces,effectiveProfile,rect,true),effectiveProfile.tolerancePt);
  else {
    routes=pairBoundaries(pieces.filter(x=>x.strokeWidth<effectiveProfile.thickStrokePt),effectiveProfile,rect);
    routes=reconcile(routes,pairBoundaries(pieces,effectiveProfile,rect,true),effectiveProfile.tolerancePt);
    const used=new Set(routes.flatMap(r=>r.sourceIds));
    const rest=pieces.filter(p=>unused(p,used));
    const thick=centerlines(rest,effectiveProfile,true),thickIds=new Set(thick.flatMap(r=>r.sourceIds));
    routes=reconcile(routes,[...thick,...centerlines(rest.filter(p=>unused(p,thickIds)),effectiveProfile)],effectiveProfile.tolerancePt);
  }
  if(!focused&&(profile.representation==='thick-line'||profile.representation==='mixed')){
    const medial=medialRoutes(acquired.paths,pieces,effectiveProfile,rect,routes);
    // Prefer analytic pairs where available; complex fallback routes fill uncovered geometry.
    routes=reconcile(routes,medial,Math.max(effectiveProfile.tolerancePt,.5));
  }
  // Apply the selected sheet-width threshold to raster-only crops too. Unknown
  // widths are not heavy evidence. All acquired traces remain in the snapshot.
  const restrictRasterWidth=!!focused||profile.representation==='thick-line';
  const selectedRaster=restrictRasterWidth?acquired.raster.filter(t=>
    t.graphicalWidthPt!==undefined&&Number.isFinite(t.graphicalWidthPt)&&t.graphicalWidthPt>0
      &&t.graphicalWidthPt>=effectiveProfile.thickStrokePt):acquired.raster;
  // Scanned OD uses traced boundaries, not one pipe per traced wall.
  let raster=rasterRoutes(selectedRaster);
  const exclusionRects=activeExclusionRects(profile);
  if(exclusionRects.length){
    raster=raster.flatMap(r=>excludeBoxesFromCurve(r.curve,exclusionRects).map((curve,i)=>{
      const sub=projectCurveSubInterval(r.curve,curve);
      return {...r,id:i===0?r.id:JSON.stringify([r.id,'ex',i]),curve,
        sourceIntervals:sub?sliceSourceIntervals(r.sourceIntervals,...sub):undefined};
    }));
  }
  const rasterCandidates=profile.representation==='pipe-od'
    ?pairBoundaries(raster.map(r=>({id:r.id,pathId:r.sourceIds[0],curve:r.curve,memberIds:r.sourceIds,
      memberIntervals:r.sourceIntervals,strokeWidth:0,style:'raster',paint:'stroke',closed:false,clipped:false,dashed:false})),
      effectiveProfile,rect)
    :raster;
  const combined=reconcileRasterWithNative([...routes,...(fittings?.routes??[])],rasterCandidates,effectiveProfile.tolerancePt);
  routes=combined.routes;
  if(assembly)routes=routes.map(route=>{
    if(route.componentHint===undefined)return route;
    const linework={...route};
    delete linework.componentHint;
    return linework;
  });
  if(focused||profile.representation==='thick-line'||profile.representation==='centerline')routes=consolidateStraightRoutes(routes,effectiveProfile.tolerancePt);
  if(!assembly&&profile.connectBranches!==false&&(focused||profile.representation==='thick-line')){
    // In an ISO scan a projected terminal touching the interior of another
    // stroke is not independent evidence of a tee. Keep exact drawn ends;
    // only the native routes can participate in the existing inferred split.
    const hasRasterIso=profile.view==='isometric'&&routes.some(r=>r.kind==='raster-stroke');
    routes=hasRasterIso
      ?[...splitUniqueBranches(routes.filter(r=>r.kind!=='raster-stroke'),effectiveProfile.tolerancePt),
        ...routes.filter(r=>r.kind==='raster-stroke')]
      :splitUniqueBranches(routes,effectiveProfile.tolerancePt);
  }
  const used=new Set(routes.flatMap(r=>r.sourceIds));
  const consumedIds=new Set(consolidated.filter(c=>fittings?.consumed.has(c.id)).flatMap(c=>c.memberIds??[c.id]));
  const remainingPathIds=[...new Set(rawPieces.filter(p=>!used.has(p.id)||consumedIds.has(p.id)).map(p=>p.pathId))];
  const representedPaths=new Set(rawPieces.map(p=>p.pathId));
  for(const path of acquired.paths)if(!representedPaths.has(path.id))remainingPathIds.push(path.id);
  const notes=[...acquired.notes];
  if(assembly)notes.push('Assembly section linework is a 2D drawing observation; no fittings, pipe walls, or physical quantities are inferred.');
  if(focused)notes.push(`Mixed: selected ${focused.basis==='connected'?'connected heavy-stroke':'separated isometric-axis heavy-stroke'} family (>= ${focused.thresholdPt.toFixed(2)} pt); thinner source paths remain available in Native CAD. Use all stroke families to reconstruct them.`);
  if(restrictRasterWidth&&selectedRaster.length<acquired.raster.length)notes.push(
    `${acquired.raster.length-selectedRaster.length} raster traces below the ${effectiveProfile.thickStrokePt.toFixed(2)} pt stroke threshold or without a measured width were not converted to pipe routes. The source is unchanged.`);
  if(pieces.some(p=>p.clipped))notes.push('Source-clipped paths retained in the source scene.');
  if(profile.representation==='pipe-od'&&raster.some(r=>r.sourceIds.some(id=>!used.has(id))))notes.push('Unpaired raster boundaries remain in the acquisition snapshot.');
  if(combined.attribution.ambiguousRasterCandidates)notes.push('Partly overlapping compound raster routes were retained as candidates; no unsupported split was inferred.');
  return {acquired,profile,routes,remainingPathIds,rasterAttribution:combined.attribution,draftingPathIds:[...new Set(allPieces.filter(p=>drafting.has(p.id)).map(p=>p.pathId))],notes};
}
