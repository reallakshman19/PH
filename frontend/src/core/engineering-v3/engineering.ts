import {associateLeaders,printedAnchors,solveLengthChains,slopeDelta,physicalElbow,elbowDisplacement,autoMaterialLinks,type LengthChain,type SlopeConstraint} from './physicalConstraints';
import {deriveSchematic} from './schematic';
import type {SchematicGraph,SchematicLinkKind} from '../schematic/connectivity';
import type {SymbolTemplateDefinition} from '../engineering-workspace/sourceRegions';
import type {RegionResult} from './contracts';
import {coordinateCallouts,slopeCallouts} from './callouts';
import type {MaterialSchedule} from './materialSchedule';
import {dimensionTexts,associateLengths,findDimensionCandidates,type DimensionCandidate,type DimensionOptions} from './dimensions';
import {interpretSpatial,dominantDirections,type SpatialOptions, type PartialPoint3} from './spatial';
import {reconstructTopology,type TopologyOptions} from './topology';
import {recognizeComponents,type ComponentKind,type SymbolTemplate} from './components';
import {solveCoordinates,type DeltaConstraint,type PositionConstraint} from './solver';
export interface EngineeringOptions {
  lengthChains?:readonly LengthChain[];
  slopeConstraints?:Readonly<Record<string,SlopeConstraint>>;
  autoCoordinateLeaders?:boolean;
  autoMaterialLeaders?:boolean;
  schematicLegacy?:SchematicGraph;
  schematicKinds?:Readonly<Record<string,SchematicLinkKind|'unknown'>>;
  materialSchedules?:readonly MaterialSchedule[];
  materialLinks?:Readonly<Record<string,string>>;
  clearedMaterialLinks?:readonly string[];
  clearedCoordinateLinks?:readonly string[];
  componentKinds?:Readonly<Record<string,ComponentKind>>;
  symbolTemplates?:readonly SymbolTemplateDefinition[];
  spatial?:SpatialOptions;
  dimensions?:DimensionOptions;
  /** Source-backed related-region evidence, replaced each time dependencies are dispatched. */
  contextDimensions?:readonly DimensionCandidate[];
  topology?:TopologyOptions;
  anchors?:Readonly<Record<string,PartialPoint3>>;
}
const VALID_COMPONENT_KINDS=new Set<ComponentKind>(['pipe','elbow','tee','reducer','flange','valve','support','gasket','bolt','instrument','other','unknown']);
function toComponentTemplates(defs:readonly SymbolTemplateDefinition[]):SymbolTemplate[]{
  return defs.flatMap(d=>{
    if(!d.segments?.length)return [];
    const rawKind=d.componentType.toLowerCase();
    const kind:ComponentKind=VALID_COMPONENT_KINDS.has(rawKind as ComponentKind)?(rawKind as ComponentKind):'unknown';
    return [{
      id:d.id??d.name,
      kind,
      ports:d.portCount??d.ports?.length??0,
      segments:d.segments,
      ...(d.ports?.length?{portDefs:d.ports}:{}),
      ...(d.allowRotation!==undefined?{allowRotation:d.allowRotation}:{}),
      ...(d.allowReflection!==undefined?{allowReflection:d.allowReflection}:{}),
      ...(d.allowUniformScale!==undefined?{allowUniformScale:d.allowUniformScale}:{}),
      ...(d.version!==undefined?{version:d.version}:{}),
    }];
  });
}
/** Common downstream engineering model for each representation and view. */
export function buildEngineeringModel(result:RegionResult,options:EngineeringOptions={}){
  if(result.profile.view==='assembly-section'){
    const topology={...reconstructTopology(result.routes,{tolerancePt:result.profile.tolerancePt,autoJoin:false}),branchCandidates:[]};
    return {
      result,schematic:undefined,dimensions:findDimensionCandidates(result,options.dimensions),
      callouts:[],slopes:[],coordinateAssociations:[],coordinateConflicts:[],chainNotes:[],
      associated:associateLengths([]),spatial:interpretSpatial(result),topology,
      components:[],physicalElbows:{},materialLinks:{},
      solved:solveCoordinates({nodeIds:[],fixed:{},deltas:[],positions:[]}),directions:dominantDirections(result.routes),
    };
  }
  const labels=dimensionTexts(result),callouts=coordinateCallouts(labels),slopes=slopeCallouts(labels);
  const templates=toComponentTemplates([...(result.profile.symbolTemplates??[]),...(options.symbolTemplates??[])]);
  const schematic=result.profile.view==='schematic'?deriveSchematic(result,options.schematicLegacy,options.schematicKinds,templates):undefined;
  const dimensions=schematic?[]:findDimensionCandidates(result,options.dimensions);
  if(!schematic&&options.contextDimensions?.length){
    const routeIds=new Set(result.routes.map(r=>r.id));
    const labels=new Set(dimensions.map(d=>d.id));
    for(const candidate of options.contextDimensions){
      if(routeIds.has(candidate.routeId)&&!labels.has(candidate.id)){
        dimensions.push(candidate);
        labels.add(candidate.id);
      }
    }
  }
  const direct=associateLengths(dimensions,options.spatial?.routeLengthsMm);
  const topology=reconstructTopology(result.routes,{tolerancePt:result.profile.tolerancePt,...options.topology,...(schematic?{autoJoin:false}:{})});
  const chains=solveLengthChains(result.routes,topology.graph,direct.lengths,schematic?[]:options.lengthChains??[],options.spatial?.routeLengthsMm);
  const associated={...direct,lengths:chains.lengths};
  const spatial=interpretSpatial(result,{...options.spatial,routeLengthsMm:associated.lengths});
  for(const route of spatial.routes){const slope=options.slopeConstraints?.[route.routeId];if(!schematic&&slope){const delta=slopeDelta(route,associated.lengths[route.routeId],slope);if(delta){route.deltaMm=delta;route.lengthMm=Math.hypot(delta.x??0,delta.y??0,delta.z??0);}}}
  const clearedCoord=new Set(options.clearedCoordinateLinks??[]);
  const rawCoordAssoc=schematic?[]:associateLeaders(result,topology.graph,callouts);
  const coordinateAssociations=clearedCoord.size
    ?rawCoordAssoc.filter(a=>!clearedCoord.has(a.labelId)&&!clearedCoord.has(a.nodeId)&&!clearedCoord.has(a.pathId))
    :rawCoordAssoc;
  const observations=printedAnchors(callouts,coordinateAssociations);
  const fixed:Record<string,PartialPoint3>={};
  if(options.autoCoordinateLeaders!==false&&!schematic){
    for(const [nodeId,anchor] of Object.entries(observations.anchors)){
      if(!clearedCoord.has(nodeId))fixed[nodeId]=anchor;
    }
  }
  for(const [id,p] of Object.entries(options.anchors??{}))fixed[id]={...fixed[id],...p};
  // Apply manual component kind overrides before physical elbow and material derivation (IR-207).
  const components=schematic?[]:recognizeComponents(result.routes,topology,options.topology?.attributes,templates).map(c=>({
    ...(result.profile.view==='isometric'||result.profile.scale!=='scaled'?{...c,projectedAngleDeg:c.projectedAngleDeg??c.angleDeg,angleDeg:undefined}:c),
    ...(options.componentKinds?.[c.id]?{kind:options.componentKinds[c.id]}:{}),
  }));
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
  const rawMaterialLinks=options.autoMaterialLeaders===false?{...(options.materialLinks??{})}:{...autoMaterialLinks(result,topology.graph,components,options.materialSchedules??[],labels,options.materialLinks)};
  for(const clearedId of options.clearedMaterialLinks??[]){
    if(!options.materialLinks||!Object.hasOwn(options.materialLinks,clearedId))delete rawMaterialLinks[clearedId];
  }
  return {result,schematic,dimensions,callouts,slopes,coordinateAssociations,coordinateConflicts:observations.conflicts,chainNotes:chains.notes,associated,spatial,topology,components:components.map(c=>physicalElbows[c.id]?{...c,angleDeg:physicalElbows[c.id].angleRad*180/Math.PI}:c),physicalElbows,materialLinks:rawMaterialLinks,solved,directions:dominantDirections(result.routes)};
}
export type EngineeringModel=ReturnType<typeof buildEngineeringModel>;
