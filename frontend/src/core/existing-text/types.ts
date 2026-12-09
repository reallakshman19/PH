import type { PageId } from '@/core/pages/types';
import type { NativeTextSourceIdentity } from './nativeTextSourceCatalog';
import type { NativeTextRowMember } from './nativeTextRows';
import type { NativeSelectionClip } from './nativeSelectionGeometry';

export type ExistingTextTransform = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface ExistingTextSourceItem {
  nativeSource?: NativeTextSourceIdentity;
  nativeRow?: readonly NativeTextRowMember[];
  /** Presentation-only known Form BBox clips in page coordinates. */
  nativeSelectionClips?: readonly NativeSelectionClip[];
  sourceIndex: number;
  text: string;
  transform: ExistingTextTransform;
  width: number;
  height: number;
  fontName?: string;
  direction?: string;
  hasEol: boolean;
}

export type ExistingTextEditability =
  | 'native-replacement-candidate'
  | 'reconstructed-candidate'
  | 'unsupported';

export type ExistingTextEditabilityReason =
  | 'EMPTY_TEXT'
  | 'INVALID_SOURCE_INDEX'
  | 'NON_FINITE_GEOMETRY'
  | 'NON_POSITIVE_ADVANCE'
  | 'NON_POSITIVE_TEXT_SCALE'
  | 'MISSING_FONT_IDENTITY'
  | 'VERTICAL_WRITING_MODE'
  | 'ROTATED_TEXT'
  | 'SKEWED_TEXT'
  | 'OCR_DERIVED_TEXT';

export interface ExistingTextPageContext {
  revisionId: string;
  pageId: PageId;
  pageIndex: number;
}

export interface ExistingTextSpan {
  nativeSource?: NativeTextSourceIdentity;
  nativeRow?: readonly NativeTextRowMember[];
  /** Presentation-only known Form BBox clips in page coordinates. */
  nativeSelectionClips?: readonly NativeSelectionClip[];
  id: string;
  revisionId: string;
  pageId: PageId;
  pageIndex: number;
  sourceIndex: number;
  text: string;
  transform: ExistingTextTransform;
  originPt: {
    x: number;
    y: number;
  };
  advanceWidthPt: number;
  sourceHeightPt: number;
  horizontalScalePt: number;
  fontSizePt: number;
  rotationDegrees: number;
  skewCosine: number;
  fontName?: string;
  direction?: string;
  hasEol: boolean;
  editability: ExistingTextEditability;
  reasons: ExistingTextEditabilityReason[];
}

export interface ExistingTextPageInspection {
  revisionId: string;
  pageId: PageId;
  pageIndex: number;
  spans: ExistingTextSpan[];
  counts: {
    nativeReplacementCandidates: number;
    reconstructedCandidates: number;
    unsupported: number;
  };
}

export interface ExistingTextStyleOverride {
  fontSizePt?: number;
  colorHex?: string;
  bold?: boolean;
  italic?: boolean;
  fontFamily?: 'Helvetica' | 'Times-Roman' | 'Courier';
  align?: import('./alignmentTypes').ExistingTextAlign;
  horizontalScalePercent?: number;
  letterSpacingPt?: number;
}

/** Font changes on a single span use the visual-clearance reconstruction path. */
export type ExistingTextSpanStyleOverride = Omit<ExistingTextStyleOverride, 'fontFamily'> & {
  fontFamily?: import('../annotations/freeTextTypography').EditablePdfFontFamily;
};

export interface ExistingTextFragmentRange {
  start: number;
  end: number;
}

export interface ExistingTextRegionConstraint {
  widthPt: number;
  heightPt: number;
  /** Explicitly selected lines below the first line. */
  followingRows?: readonly ExistingTextSpan[];
}

export interface ExistingTextRegionPreview {
  widthPt: number;
  heightPt: number;
  font: string;
  fontSizePt: number;
  lines: Array<{ text: string; leftPt: number; baselineFromTopPt: number }>;
  spacedAroundPaint?: true;
  warnings?: string[];
}

export interface ExistingTextEditIntent {
  schemaVersion: 1;
  sourceRevisionId: string;
  pageId: PageId;
  spanId: string;
  sourceIndex: number;
  expectedText: string;
  replacementText: string;
  /** UTF-16 range of the changed source show within the fully selected row. */
  sourceFragment?: ExistingTextFragmentRange;
  /** Ordered changed ranges for an atomic, fixed-slot row edit. */
  sourceFragments?: readonly ExistingTextFragmentRange[];
  /** A layout-checked direct rewrite. The writer verifies the fit again. */
  nativeFontEdit?: true;
  /** First source-show range in a reconstructed multi-show row. */
  rowRewrite?: ExistingTextFragmentRange;
  regionReflow?: ExistingTextRegionConstraint;
  sourceEditability:
    | 'native-replacement-candidate'
    | 'reconstructed-candidate';
  styleOverride?: ExistingTextSpanStyleOverride;
}

export interface ExistingTextIntentValidation {
  ok: boolean;
  errors: string[];
}
