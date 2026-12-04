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
export interface EngineeringOptions {schematicLegacy?:SchematicGraph;schematicKinds?:Readonly<Record<string,SchematicLinkKind|'unknown'>>;materialSchedules?:readonly MaterialSchedule[];materialLinks?:Readonly<Record<string,string>>;spatial?:SpatialOptions;dimensions?:DimensionOptions;topology?:TopologyOptions;anchors?:Readonly<Record<string,PartialPoint3>>}
/** Common downstream engineering model for each representation and view. */
export function buildEngineeringModel(result:RegionResult,options:EngineeringOptions={}){
  const labels=dimensionTexts(result),callouts=coordinateCallouts(labels),slopes=slopeCallouts(labels);
  const schematic=result.profile.view==='schematic'?deriveSchematic(result,options.schematicLegacy,options.schematicKinds):undefined;
  const dimensions=schematic?[]:findDimensionCandidates(result,options.dimensions);
  const associated=associateLengths(dimensions,options.spatial?.routeLengthsMm);
  const spatial=interpretSpatial(result,{...options.spatial,routeLengthsMm:associated.lengths});
  const topology=reconstructTopology(result.routes,{tolerancePt:result.profile.tolerancePt,...options.topology});
  const components=schematic?[]:recognizeComponents(result.routes,topology,options.topology?.attributes).map(c=>result.profile.view==='isometric'||result.profile.scale!=='scaled'?{...c,projectedAngleDeg:c.projectedAngleDeg??c.angleDeg,angleDeg:undefined}:c);
  const deltas:DeltaConstraint[]=[],positions:PositionConstraint[]=[];
  const byRoute=new Map(spatial.routes.map(r=>[r.routeId,r]));
  for(const edge of topology.graph.edges){
    const route=byRoute.get(edge.routeId);if(!route)continue;
    if(route.deltaMm)deltas.push({id:edge.routeId,from:edge.start,to:edge.end,deltaMm:route.deltaMm});
    if(Object.keys(route.start).length)positions.push({id:edge.routeId+'/start',nodeId:edge.start,position:route.start});
    if(Object.keys(route.end).length)positions.push({id:edge.routeId+'/end',nodeId:edge.end,position:route.end});
  }
  // Sheet joins deliberately do not introduce a physical length or zero-displacement constraint.
  const solved=solveCoordinates({nodeIds:topology.graph.nodes.map(n=>n.id),fixed:options.anchors,deltas,positions});
  return {result,schematic,dimensions,callouts,slopes,associated,spatial,topology,components,solved,directions:dominantDirections(result.routes)};
}
export type EngineeringModel=ReturnType<typeof buildEngineeringModel>;
