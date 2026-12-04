import {associateLeaders,printedAnchors,solveLengthChains,slopeDelta,physicalElbow,elbowDisplacement,autoMaterialLinks,type LengthChain,type SlopeConstraint} from './physicalConstraints';
import {deriveSchematic} from './schematic';
import type {SchematicGraph,SchematicLinkKind} from '../schematic/connectivity';
import type {RegionResult} from './contracts';
import {coordinateCallouts,slopeCallouts} from './callouts';
import type {MaterialSchedule} from './materialSchedule';
import {dimensionTexts,associateLengths,findDimensionCandidates,type DimensionOptions} from './dimensions';
import {interpretSpatial,dominantDirections,type SpatialOptions, type PartialPoint3} from './spatial';
import {reconstructTopology,type TopologyOptions} from './topology';
import {recognizeComponents} from './components';
import {solveCoordinates,type DeltaConstraint,type PositionConstraint} from './solver';
export interface EngineeringOptions {lengthChains?:readonly LengthChain[];slopeConstraints?:Readonly<Record<string,SlopeConstraint>>;autoCoordinateLeaders?:boolean;autoMaterialLeaders?:boolean;schematicLegacy?:SchematicGraph;schematicKinds?:Readonly<Record<string,SchematicLinkKind|'unknown'>>;materialSchedules?:readonly MaterialSchedule[];materialLinks?:Readonly<Record<string,string>>;spatial?:SpatialOptions;dimensions?:DimensionOptions;topology?:TopologyOptions;anchors?:Readonly<Record<string,PartialPoint3>>}
/** Common downstream engineering model for each representation and view. */
export function buildEngineeringModel(result:RegionResult,options:EngineeringOptions={}){
  const labels=dimensionTexts(result),callouts=coordinateCallouts(labels),slopes=slopeCallouts(labels);
  const schematic=result.profile.view==='schematic'?deriveSchematic(result,options.schematicLegacy,options.schematicKinds):undefined;
  const dimensions=schematic?[]:findDimensionCandidates(result,options.dimensions);
  const direct=associateLengths(dimensions,options.spatial?.routeLengthsMm);
  const topology=reconstructTopology(result.routes,{tolerancePt:result.profile.tolerancePt,...options.topology,...(schematic?{autoJoin:false}:{})});
  const chains=solveLengthChains(result.routes,topology.graph,direct.lengths,schematic?[]:options.lengthChains??[],options.spatial?.routeLengthsMm);
  const associated={...direct,lengths:chains.lengths};
  const spatial=interpretSpatial(result,{...options.spatial,routeLengthsMm:associated.lengths});
  for(const route of spatial.routes){const slope=options.slopeConstraints?.[route.routeId];if(!schematic&&slope){const delta=slopeDelta(route,associated.lengths[route.routeId],slope);if(delta){route.deltaMm=delta;route.lengthMm=Math.hypot(delta.x??0,delta.y??0,delta.z??0);}}}
  const coordinateAssociations=schematic?[]:associateLeaders(result,topology.graph,callouts);
  const observations=printedAnchors(callouts,coordinateAssociations);
  const fixed:Record<string,PartialPoint3>={};
  if(options.autoCoordinateLeaders!==false&&!schematic)Object.assign(fixed,observations.anchors);
  for(const [id,p] of Object.entries(options.anchors??{}))fixed[id]={...fixed[id],...p};
  const components=schematic?[]:recognizeComponents(result.routes,topology,options.topology?.attributes).map(c=>result.profile.view==='isometric'||result.profile.scale!=='scaled'?{...c,projectedAngleDeg:c.projectedAngleDeg??c.angleDeg,angleDeg:undefined}:c);
  const deltas:DeltaConstraint[]=[],positions:PositionConstraint[]=[];
  const byRoute=new Map(spatial.routes.map(r=>[r.routeId,r]));
  for(const edge of topology.graph.edges){
    const route=byRoute.get(edge.routeId);if(!route)continue;
    if(route.deltaMm)deltas.push({id:edge.routeId,from:edge.start,to:edge.end,deltaMm:route.deltaMm});
    if(Object.keys(route.start).length)positions.push({id:edge.routeId+'/start',nodeId:edge.start,position:route.start});
    if(Object.keys(route.end).length)positions.push({id:edge.routeId+'/end',nodeId:edge.end,position:route.end});
  }
  for(const c of components){const delta=elbowDisplacement(c,topology.graph,spatial.routes,result.routes),edge=topology.graph.edges.find(e=>e.routeId===c.routeIds[0]);if(delta&&edge)deltas.push({id:c.id+'/bend',from:edge.start,to:edge.end,deltaMm:delta});}
  // Sheet joins deliberately do not introduce a physical length or zero-displacement constraint.
  const solved=solveCoordinates({nodeIds:topology.graph.nodes.map(n=>n.id),fixed:schematic?{}:fixed,deltas,positions});
  const physicalElbows:Record<string,NonNullable<ReturnType<typeof physicalElbow>>>=Object.fromEntries(components.flatMap(c=>{const bend=physicalElbow(c,topology.graph,result.routes,solved.coordinates);return bend?[[c.id,bend] as const]:[];}));
  const materialLinks=options.autoMaterialLeaders===false?options.materialLinks??{}:autoMaterialLinks(result,topology.graph,components,options.materialSchedules??[],labels,options.materialLinks);
  return {result,schematic,dimensions,callouts,slopes,coordinateAssociations,coordinateConflicts:observations.conflicts,chainNotes:chains.notes,associated,spatial,topology,components:components.map(c=>physicalElbows[c.id]?{...c,angleDeg:physicalElbows[c.id].angleRad*180/Math.PI}:c),physicalElbows,materialLinks,solved,directions:dominantDirections(result.routes)};
}
export type EngineeringModel=ReturnType<typeof buildEngineeringModel>;
