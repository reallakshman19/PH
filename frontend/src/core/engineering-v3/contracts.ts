import type {CadHarvestedPath,CadTextAnchor,Point2D} from '../cad-geometry/types';
import type {SceneRect} from '../cad-geometry/sourceScene';
import type {PathSegment} from '../engineering-canvas/curveIntersections';
import type {CadContent} from '../engineering-canvas/cadContent';
import type {RecognitionTarget,RegionPurpose,SourceRegion,SymbolTemplateDefinition} from '../engineering-workspace/sourceRegions';

export interface SourceInterval {
  pathId:string;
  segmentIndex:number;
  t0:number;
  t1:number;
  pageId?:string;
  pageNumber?:number;
}
export interface ScopedExclusionMask {
  id?:string;
  rect:Box;
  targets?:readonly RecognitionTarget[];
  pageId?:string;
}
export type Representation='centerline'|'pipe-od'|'thick-line'|'mixed';
export interface RegionProfile {
  view:'isometric'|'plan'|'elevation'|'schematic'|'section'|'assembly-section';
  sectionCutConfirmed?:boolean;
  representation:Representation;
  source:'auto'|'native'|'raster'|'hybrid';
  scale:'nts'|'scaled'|'dimension-driven'|'unknown';
  /** All geometry tolerances are sheet points, never physical millimetres. */
  tolerancePt:number;
  minPairWidthPt:number;
  maxPairWidthPt:number;
  thickStrokePt:number;
  layers?:readonly string[];
  drafting?:'separate'|'include';
  strokeFocus?:'auto'|'all';
  connectBranches?:boolean;
  schematicDashedSignals?:boolean;
  recognizeFittings?:boolean;
  purpose?:RegionPurpose;
  targets?:readonly RecognitionTarget[];
  excludedRects?:readonly Box[];
  excludedMasks?:readonly ScopedExclusionMask[];
  symbolTemplates?:readonly SymbolTemplateDefinition[];
}
export function profileForRegion(region:SourceRegion):RegionProfile{
  const rec=region.recognition,adv=rec?.advanced;
  const view=region.view==='section'||region.view==='assembly-section'?region.view:rec?.purpose==='schematic'?'schematic'
    :region.view==='isometric'?'isometric'
    :region.view==='elevation'?'elevation'
    :region.view==='schematic'?'schematic':'plan';
  const representation=rec?.representation&&rec.representation!=='auto'
    ?rec.representation
    :region.lines==='paired-outlines'?'pipe-od':region.lines==='centerline'?'centerline':'mixed';
  const scale=rec?.scaleBasis==='written-dimensions'?'dimension-driven'
    :rec?.scaleBasis&&rec.scaleBasis!=='unknown'?rec.scaleBasis
    :region.scale;
  const profile:RegionProfile={
    view,representation,source:rec?.source??'auto',scale,
    tolerancePt:adv?.tolerancePt??.35,
    minPairWidthPt:adv?.minPairWidthPt??1,
    maxPairWidthPt:adv?.maxPairWidthPt??50,
    thickStrokePt:adv?.thickStrokePt??2,
  };
  if(view==='section'&&rec?.sectionCutConfirmed===true)profile.sectionCutConfirmed=true;
  if(adv?.layers?.length)profile.layers=adv.layers;
  if(adv?.drafting!==undefined)profile.drafting=adv.drafting;
  if(adv?.strokeFocus!==undefined)profile.strokeFocus=adv.strokeFocus;
  if(adv?.connectBranches!==undefined)profile.connectBranches=adv.connectBranches;
  if(adv?.schematicDashedSignals!==undefined)profile.schematicDashedSignals=adv.schematicDashedSignals;
  if(adv?.recognizeFittings!==undefined)profile.recognizeFittings=adv.recognizeFittings;
  if(rec?.purpose!==undefined)profile.purpose=rec.purpose;
  if(rec?.symbolTemplate)profile.symbolTemplates=[rec.symbolTemplate];
  return profile;
}
export interface RegionInput {
  documentId:string; revision:string; region:SourceRegion;
}
export interface RasterTrace {id:string;points:readonly Point2D[]; graphicalWidthPt?:number}
export interface AcquiredRegion {
  input:RegionInput;
  paths:readonly CadHarvestedPath[];
  text:readonly CadTextAnchor[];
  ocr:readonly CadContent[];
  raster:readonly RasterTrace[];
  imageXObjectCount?:number;
  /** Slim project archives keep editable routes but omit bulky source geometry. */
  archiveGeometryOmitted?:true;
  notes:readonly string[];
}
export interface CurvePiece {
  id:string; pathId:string; curve:PathSegment; memberIds?:readonly string[];
  interval?:SourceInterval; memberIntervals?:readonly SourceInterval[];
  layer?:string; strokeWidth:number; style:string;
  paint:CadHarvestedPath['paintingOp']; closed:boolean; clipped:boolean; dashed:boolean;
}
/** Allow only subpixel source-path quantization at a printed junction's edge.
 * This is not the general endpoint join tolerance, and it never moves the ink. */
export const sourceDotEndpointRadius=(radius:number):number=>radius+Math.min(.02,radius*.02);
export interface SchematicJunctionWitness {
  sourcePathId:string;
  point:Point2D;
  radius:number;
}
export interface Route {
  id:string;
  kind:'centerline'|'paired-boundary'|'thick-stroke'|'filled-outline'|'raster-stroke';
  curve:PathSegment;
  sourceIds:readonly string[];
  sourceIntervals?:readonly SourceInterval[];
  /** Pixel traces never become native source ownership. Optional on pre-attribution projects. */
  acquisitionSource?:'native'|'raster'|'authored'|'mixed';
  graphicalWidthPt?:number;
  graphicalEndWidthsPt?:readonly [number,number];
  schematicKind?:'process'|'signal'|'unknown';
  /** Auto-inferred unlayered process route: only witnessed ends may join. */
  schematicJunctions?:readonly [SchematicJunctionWitness|null,SchematicJunctionWitness|null];
  componentHint?:'reducer'|'valve'|'flange';
  layer?:string;
  /** Engineering OD/length are intentionally not derived from graphical widths. */
}
export interface RasterAttribution {
  nativeCandidates:number; rasterCandidates:number;
  coveredRasterCandidates:number; trimmedRasterCandidates:number;
  retainedRasterCandidates:number; ambiguousRasterCandidates:number;
}
export interface RegionResult {
  acquired:AcquiredRegion; profile:RegionProfile;
  routes:readonly Route[];
  remainingPathIds:readonly string[];
  draftingPathIds?:readonly string[];
  rasterAttribution?:RasterAttribution;
  section?:import('./sectionRecognition').PipeSectionRecognition;
  notes:readonly string[];
}
export type Box=SceneRect;
