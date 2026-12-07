import type { ReviewMetadata } from '../review/types';
import type { PageId } from '../pages/types';
export type { ReviewStatus } from '../review/types';

import type { AnnotationType } from './annotationTypes';
import type { CloudArcStyle } from './cloudArcGeometry';
import type { CalloutTextRun } from './calloutTextRuns';
export type { AnnotationType } from './annotationTypes';
export type { ScaleCalibration, DimensionUnit } from './calibration';


export interface AnnotationStyle {
  stroke?: string;
  fill?: string;
  textColor?: string;
  strokeWidth?: number;
  opacity?: number;
  fontSize?: number;
  fontWeight?: 'normal' | 'bold';
  textAlign?: 'left' | 'center' | 'right';
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export type CalloutShelfStyle = 'underline' | 'midpoint' | 'none';

export interface CalloutLeaderBranch {
  id: string;
  anchor: Point2D;
  knee?: Point2D | null;
  leaderStyle?: 'straight' | 'elbow';
  arrowHead?: 'open' | 'filled' | 'circle' | 'square' | 'slash' | 'diamond' | 'none';
}

export type NativeInteropFidelityClass =
  | 'NATIVE_SUPPORTED'
  | 'NATIVE_PRESERVED_READ_ONLY'
  | 'MUTATED_USER_EDIT'
  | 'NATIVE_DEGRADED'
  | 'VISUAL_ONLY'
  | 'UNKNOWN';

export interface AnnotationNativeInteropState {
  fidelityClass: NativeInteropFidelityClass;
  reason?: 'RICH_TEXT' | 'USER_EDITED';
  /** Native /RC rich-text semantics are present and must not be flattened silently. */
  richText?: boolean;
  /** FreeText /DS default style is present and preserved with /RC. */
  defaultStyle?: boolean;
  /** Native semantics observed at import time; used as a writer fail-closed oracle. */
  protectedSnapshot?: {
    type: AnnotationType;
    text: string;
    content?: string;
    fontSize?: number;
    fontWeight?: 'normal' | 'bold';
    fontStyle?: 'normal' | 'italic';
    fontFamily?: string;
    textColor?: string;
    textAlign?: 'left' | 'center' | 'right';
    lineHeight?: number;
    autoSize?: boolean;
  };
}

export interface AnnotationData extends Record<string, unknown> {
  /** Only explicit user update actions may populate this source-bound record. */
  nativeEditProvenance?: import('./nativeIntegrity').NativeEditProvenance;
  // ── text ──────────────────────────────────────────────
  text?: string;
  calloutTextRuns?: CalloutTextRun[];
  title?: string;
  content?: string;
  fontSize?: number;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  fontFamily?: string;
  textAlign?: 'left' | 'center' | 'right';
  textColor?: string;
  lineHeight?: number;
  autoSize?: boolean;

  // ── appearance ────────────────────────────────────────
  backgroundColor?: string;
  borderColor?: string;
  borderWidth?: number;
  borderStyle?: 'solid' | 'dashed' | 'dotted' | 'none';
  borderRadius?: number;
  opacity?: number;

  // ── leader / callout ─────────────────────────────────
  anchor?: Point2D;
  knee?: Point2D;
  leaderStyle?: 'straight' | 'elbow';
  arrowHead?: 'open' | 'filled' | 'circle' | 'square' | 'slash' | 'diamond' | 'none';
  leaders?: CalloutLeaderBranch[];
  shelfStyle?: CalloutShelfStyle;
  shelfLength?: number;

  // ── dimension / calibration ───────────────────────────
  dimensionScale?: number;
  dimensionUnit?: 'mm' | 'cm' | 'm' | 'in' | 'ft';
  dimensionPrecision?: number;
  dimensionText?: string;
  p1?: Point2D;
  p2?: Point2D;
  isDimension?: boolean;
  isPipeRun?: boolean;
  /** Source geometry or measurement intent used to protect native lines. */
  nativeLineIntent?: 'geometry' | 'native-measurement' | 'app-measurement';

  // ── piping / CAESAR II metadata ───────────────────────
  branchName?: string;
  startNodeNumber?: number;
  nodeIncrement?: number;
  elevationZ?: number;
  nodeElevations?: Record<number, number>;
  routingMode?: 'plan' | 'isometric';
  boreMm?: number;
  outerDiameterMm?: number;
  wallThickness?: number;
  pipingP1?: number;
  t1?: number;
  t2?: number;
  t3?: number;
  fluidDensity?: number;
  pipingClass?: string;
  materialName?: string;

  // ── cloud ─────────────────────────────────────────────
  cloudArcRadius?: number;
  cloudInverted?: boolean;
  cloudArcStyle?: CloudArcStyle;

  // ── line end styles ───────────────────────────────────
  lineStartCap?: 'none' | 'arrow' | 'circle' | 'square';
  lineEndCap?: 'none' | 'arrow' | 'circle' | 'square';

  // ── ink / polygon / text markup ───────────────────────
  paths?: Array<number[]>;
  points?: number[];
  /** Explicit frame for data.points: 'page' = page view-space, 'rect-local' = offset from annotation.rect origin. */
  coordinateSpace?: 'page' | 'rect-local';
  /** Original OCG / CAD layer name when imported or categorized from vector PDF geometry. */
  cadLayerName?: string;
  /** Marks annotations materialized from PDF vector extraction (Layer 1 -> Layer 2). */
  importedFromPdfVector?: boolean;
  /** Marks annotations produced by the Layer 5 raster auto-vectorize pipeline. */
  importedFromRasterTrace?: boolean;
  /**
   * Text-markup quadrilateral x/y pairs normalized to the annotation Rect.
   * Values preserve native multi-quad geometry while remaining portable across
   * local translation/resizing. Eight numbers represent one quadrilateral.
   */
  textMarkupQuads?: number[];

  // ── stamp ─────────────────────────────────────────────
  stampLabel?: string;
  stampImageDataUrl?: string;
  stampStyle?: 'approved' | 'rejected' | 'draft' | 'confidential' | 'custom';
  nativeStampAppearanceKind?: 'generated' | 'imported';
  /** Page rotation against which generated artwork was laid out. */
  nativeStampBasisRotation?: number;
  /** Session-only basis of the original source of a copied generated stamp. */
  nativeStampCopySourceBasisRotation?: number;

  // ── sticky note ───────────────────────────────────────
  isCollapsed?: boolean;
  author?: string;
  /**
   * Native /Text annotation icon name (/Name: Comment, Note, Key, Help,
   * NewParagraph, Paragraph, Insert, or a viewer-specific name). Set only for
   * notes imported from a PDF; while collapsed they render as this icon in
   * their /C colour, matching other PDF viewers.
   */
  noteIcon?: string;

  // ── meta ──────────────────────────────────────────────
  locked?: boolean;
  zIndex?: number;
  rotation?: number;
  review?: ReviewMetadata;
  style?: AnnotationStyle;
  geometryVersion?: number;
  normalizedGeometry?: unknown;
  nativeInterop?: AnnotationNativeInteropState;
  /** Page-scoped native /NM when the application ID was disambiguated. */
  nativeOriginalName?: string;
  /** A same-page /NM collision cannot be safely addressed by name alone. */
  nativeIdentityAmbiguous?: boolean;
  /** Original object reference for unnamed native annotations in this revision. */
  nativeSourceRef?: string;
  /** Explicitly removed native reply identities; other opaque replies stay intact. */
  nativeDeletedReplyIds?: string[];
  /** Ephemeral PDF.js identity for the native appearance in the loaded revision. */
  nativeAppearanceRef?: string;
  /** True for imported external artwork that should be previewed from /AP rather than approximated. */
  nativeAppearanceImported?: boolean;
  /** Original PDF /Rect in the page's unscaled visual coordinate system. */
  nativeAppearanceRect?: Rect;
  /** Original interactive body geometry (callouts may be smaller than /Rect). */
  nativeAppearanceBodyRect?: Rect;
  /** Original /CL endpoint at the text box, in displayed page coordinates. */
  nativeCalloutAttachment?: Point2D;
  /** The original callout drawing cannot be safely separated into body and leader. */
  nativeCalloutLeaderReadOnly?: boolean;
  nativeCalloutResizeReadOnly?: boolean;
  /** A local visual edit invalidated the cached source appearance preview. */
  nativeAppearanceDirty?: boolean;
  nativeAppearanceRotation?: number;
  /** Reader-derived original view rotation of a rigid-transformable FreeText AP. */
  nativeFreeTextSourceRotation?:number;
  /** Explicit group-scale intent; field transitions are recorded with history. */
  nativeFreeTextGroupAffine?:boolean;
  nativeAppearancePageRotation?: number;
  /** Ephemeral source validation for native square/circle appearance rotation. */
  nativeBoxShapeImported?: boolean;
  nativeBoxShapeHasAppearance?: boolean;
  nativeBoxShapeSourceHash?: string;
  nativeBoxShapeTurn?: { turns: number; sourceHash?: string };
  /** Derived from verified source AP; never trust persisted sidecar values. */
  nativeBoxShapeGenerated?: boolean;
  nativeBoxShapeGeneratedOrientation?: number;
  /** Ephemeral capability derived from the current native markup appearance. */
  nativeMarkupRotationSourceHash?: string;
  nativeMarkupTurn?: { turns: number; sourceHash: string };
  /** Verified quarter-turn offset relative to the page for a saved markup. */
  nativeMarkupPreviewOffset?: number;
  /** Derived from the verified native PDF appearance, never trusted from stored data. */
  nativeMarkupGeneratedAppearance?: boolean;
  /** Local creation state; the writer must reject it for an existing native source. */
  nativeMarkupDraft?: { basisRotation: number; turns: number };
  /** Rotation needed to retain a copied text annotation's visual orientation. */
  nativeOrientationAdjustment?: number;
  /** Origin used to clone native appearance and popup graphs within a PDF. */
  nativeCopySource?: { pageNumber: number; nativeName: string; ambiguous?: boolean; requiresSource?: boolean; assetId?: string };
}

export interface PdfAnnotation {
  id: string;
  type: AnnotationType;
  /**
   * Canonical page identity for PDF-backed sessions.
   *
   * Optional during migration so legacy persisted/native annotations can be
   * hydrated by pageNumber and upgraded at the session boundary.
   */
  pageId?: PageId;
  /**
   * One-based compatibility/render position derived from PageGraph when pageId
   * is available. Do not treat this as persistent identity.
   */
  pageNumber: number;
  rect: Rect;
  data: AnnotationData;
  createdAt: number;
  updatedAt: number;
}


export interface AnnotationNodeProps<T extends AnnotationType = AnnotationType> {
  annotation: PdfAnnotation & { type: T };
  rect: Rect;
  scale: number;
  isSelected: boolean;
  /** Mirrors appearance without exposing editor hit targets or controls. */
  previewOnly?: boolean;
  /** Live engineering decorations, never part of the PDF annotation appearance. */
  showEngineeringLabels?: boolean;
  isEditing?: boolean;
  editingValue?: string;
  pageRotation?: number;
  nativeAppearanceUrl?: string;
  nativeAppearanceState?: 'loading' | 'unavailable';
  onSelect: (e: React.PointerEvent<HTMLDivElement>) => void;
  onTransformStart: (e: React.PointerEvent<HTMLDivElement>, mode: 'move' | 'resize' | 'move-all') => void;
  onDoubleClick?: () => void;
  onCommitEdit?: (value: string, stylePatch?: Record<string, unknown>) => void;
  onVertexDragStart?: (e: React.PointerEvent<SVGElement>, vertexIndex: number) => void;
  onInsertMidpointVertex?: (segmentIndex: number, midpoint: Point2D) => void;
  onDeleteVertex?: (vertexIndex: number) => void;
}
