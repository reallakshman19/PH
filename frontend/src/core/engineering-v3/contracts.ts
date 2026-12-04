import type {CadHarvestedPath,CadTextAnchor,Point2D} from '../cad-geometry/types';
import type {SceneRect} from '../cad-geometry/sourceScene';
import type {PathSegment} from '../engineering-canvas/curveIntersections';
import type {CadContent} from '../engineering-canvas/cadContent';
import type {SourceRegion} from '../engineering-workspace/sourceRegions';

export type Representation='centerline'|'pipe-od'|'thick-line'|'mixed';
export interface RegionProfile {
  view:'isometric'|'plan'|'elevation'|'schematic';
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
}
export function profileForRegion(region:SourceRegion):RegionProfile{
  return {view:region.view==='isometric'?'isometric':region.view==='elevation'?'elevation':region.view==='schematic'?'schematic':'plan',
    representation:region.lines==='paired-outlines'?'pipe-od':region.lines==='centerline'?'centerline':'mixed',
    source:'auto',scale:region.scale,tolerancePt:.35,minPairWidthPt:1,maxPairWidthPt:50,thickStrokePt:2};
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
  notes:readonly string[];
}
export interface CurvePiece {
  id:string; pathId:string; curve:PathSegment; memberIds?:readonly string[];
  layer?:string; strokeWidth:number; style:string;
  paint:CadHarvestedPath['paintingOp']; closed:boolean; clipped:boolean; dashed:boolean; 
}
export interface Route {
  id:string;
  kind:'centerline'|'paired-boundary'|'thick-stroke'|'filled-outline'|'raster-stroke';
  curve:PathSegment;
  sourceIds:readonly string[];
  graphicalWidthPt?:number;
  graphicalEndWidthsPt?:readonly [number,number];
  schematicKind?:'process'|'signal'|'unknown';
  componentHint?:'reducer'|'valve'|'flange';
  layer?:string;
  /** Engineering OD/length are intentionally not derived from graphical widths. */
}
export interface RegionResult {
  acquired:AcquiredRegion; profile:RegionProfile;
  routes:readonly Route[];
  remainingPathIds:readonly string[];
  draftingPathIds?:readonly string[];
  notes:readonly string[];
}
export type Box=SceneRect;
