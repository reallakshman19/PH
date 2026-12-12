import type { PageId } from '../pages/types';

export type WriterElementKind =
  | 'richTextBox'
  | 'textCallout'
  | 'reviewLabel'
  | 'textStamp'
  | 'richNote'
  | 'tableBox'
  | 'imageBox';

export type WriterReviewStatus =
  | 'open'
  | 'inProgress'
  | 'resolved'
  | 'rejected';

export type WriterReviewPriority =
  | 'low'
  | 'medium'
  | 'high'
  | 'critical';

export type WriterReviewCategory =
  | 'general'
  | 'engineering'
  | 'design'
  | 'safety'
  | 'client'
  | 'construction'
  | 'qa';

export interface WriterReviewMetadata {
  status: WriterReviewStatus;
  priority: WriterReviewPriority;
  category: WriterReviewCategory;
  author?: string;
  assignee?: string;
  dueDate?: string;
  commentId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PdfPoint {
  /**
   * PDF page coordinate in points.
   * Origin: bottom-left of unrotated PDF page.
   */
  x: number;
  y: number;
}

export interface PdfRect {
  /**
   * PDF page coordinate in points.
   * Origin: bottom-left of unrotated PDF page.
   */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportPoint {
  /**
   * CSS viewport/page coordinate.
   * Origin: top-left of rendered page surface.
   */
  x: number;
  y: number;
}

export interface ViewportRect {
  /**
   * CSS viewport/page coordinate.
   * Origin: top-left of rendered page surface.
   */
  x: number;
  y: number;
  width: number;
  height: number;
}

export type WriterRotation = 0 | 90 | 180 | 270;

export interface WriterPageViewport {
  pdfWidth: number;
  pdfHeight: number;
  scale: number;
  rotation: WriterRotation;
}

export type WriterDocumentMode = 'pdfOverlay' | 'blankDocument';

export type WriterPagePreset = 'A4' | 'Letter' | 'Legal' | 'Custom';

export type WriterPageTemplateKind =
  | 'blank'
  | 'ruled'
  | 'grid'
  | 'dot-grid'
  | 'cornell'
  | 'music-staff';

export interface WriterPageTemplateOptions {
  kind: WriterPageTemplateKind;
  spacing?: number;
  lineColor?: string;
  lineWidth?: number;
  marginLineColor?: string;
  showMarginLine?: boolean;
  dotSize?: number;
}

/** Export-only physical footer evidence; ordinary Writer page settings unchanged. */
export interface WriterSourceDocxFooter {top:number;bottom:number;fontSize?:number;textLeft?:number;numberRight?:number;numberFormat?:'page-of'|'slash';fontFamily?:string;bold?:boolean;italic?:boolean}
export interface WriterPageSetupV2 {
  preset: WriterPagePreset;
  width: number;
  height: number;
  unit: 'pt';
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  backgroundColor?: string;
  /** Optional plain-text ruled header, repeated on every Blank Writer page. */
  runningHeader?: string;
  runningHeaderAlignment?: 'left' | 'center' | 'right';
  runningHeaderRule?: boolean;
  runningHeaderRuleColor?: string;
  /** Plain editable text and optional automatic Page X of Y in one footer. */
  runningFooter?: string;
  runningFooterAlignment?: 'left' | 'center' | 'right';
  footerPageNumbers?: boolean;
  sourceDocxFooter?:WriterSourceDocxFooter;
  /** Export-only native two-column geometry in source points. */
  sourceDocxColumns?:{left:number;right:number;width:number;rightWidth?:number;gap:number;bandTop?:number};
  /** Export-only measured native running-header placement. */
  sourceDocxHeader?:{top:number;bottom:number;left:number;right:number;fontSize?:number;fontFamily?:string;bold?:boolean;italic?:boolean};
  pageTemplate?: WriterPageTemplateOptions;
  pageTemplates?: Record<number, WriterPageTemplateOptions>;
}

export interface WriterDocumentMetaV2 {
  documentFingerprint: string;
  mode: WriterDocumentMode;
  title?: string;
  pageSetup: WriterPageSetupV2;
  pageCount: number;
  createdAt: string;
  updatedAt: string;
}

export const WRITER_PAGE_PRESETS: Record<Exclude<WriterPagePreset, 'Custom'>, WriterPageSetupV2> = {
  A4: {
    preset: 'A4',
    width: 595.28,
    height: 841.89,
    unit: 'pt',
    marginTop: 72,
    marginRight: 72,
    marginBottom: 72,
    marginLeft: 72,
    backgroundColor: '#ffffff',
  },
  Letter: {
    preset: 'Letter',
    width: 612,
    height: 792,
    unit: 'pt',
    marginTop: 72,
    marginRight: 72,
    marginBottom: 72,
    marginLeft: 72,
    backgroundColor: '#ffffff',
  },
  Legal: {
    preset: 'Legal',
    width: 612,
    height: 1008,
    unit: 'pt',
    marginTop: 72,
    marginRight: 72,
    marginBottom: 72,
    marginLeft: 72,
    backgroundColor: '#ffffff',
  },
};

export interface WriterAssetRef {
  id: string;
  kind: 'image';
  mimeType: string;
  dataUrl?: string;
  width?: number;
  height?: number;
}

export type WriterTableHorizontalAlignment =
  | 'left'
  | 'center'
  | 'right'
  | 'justify';

export type WriterTableVerticalAlignment =
  | 'top'
  | 'middle'
  | 'bottom';

export type WriterTableBorderStyle =
  | 'none'
  | 'single'
  | 'dashed'
  | 'dotted'
  | 'double';

export interface WriterTableBorder {
  style?: WriterTableBorderStyle;
  color?: string;

  /**
   * Border width in points. Kept intentionally renderer-neutral.
   * PDF export and DOCX export may quantize differently.
   */
  width?: number;
}

export interface WriterTableCellStyle {
  alignment?: WriterTableHorizontalAlignment;
  verticalAlign?: WriterTableVerticalAlignment;

  fontFamily?: string;
  fontSize?: number;
  textColor?: string;

  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;

  backgroundColor?: string;

  /**
   * Cell padding in points.
   */
  padding?: number;
  /** Independently measured source text inset, used by physical-layout export. */
  sourceInsets?:Partial<Record<'top'|'bottom'|'left'|'right',number>>;
  /** Physical-layout alignment can differ from inferred editable flow alignment. */
  sourceAlignment?:'left'|'center'|'right';

  borders?: {
    top?: WriterTableBorder;
    right?: WriterTableBorder;
    bottom?: WriterTableBorder;
    left?: WriterTableBorder;
  };
}

export interface WriterTableColumn {
  id: string;
  label?: string;

  /**
   * Column width in PDF/Writer points.
   * DOCX export converts this to table cell width hints.
   */
  width?: number;

  /**
   * Optional default style for cells in this column.
   */
  style?: WriterTableCellStyle;
}

export interface WriterTableCell {
  id: string;
  text: string;
  /** Optional canonical rich text. Concatenated runs equal text; run sizes use CSS px (Table Pro units). */
  runs?: import('../../../packages/table-pro/src/content.js').TextRun[];
  colSpan?: number;
  rowSpan?: number;
  style?: WriterTableCellStyle;

  /**
   * Marks this cell as visually/structurally covered by a merged master cell.
   * The master cell stores colSpan/rowSpan.
   */
  mergedInto?: {
    rowIndex: number;
    columnIndex: number;
  };
}

export interface WriterTableRow {
  id: string;
  cells: WriterTableCell[];

  /**
   * Optional row height in Writer/PDF points.
   * Used by overlay editing and can later be mapped to DOCX row height.
   */
  height?: number;
}

export interface WriterTableData {
  columns: WriterTableColumn[];
  rows: WriterTableRow[];

  /**
   * Default true for backward compatibility:
   * column labels are exported as the first header row.
   */
  hasHeaderRow?: boolean;

  /**
   * Optional table-wide default cell style.
   */
  defaultCellStyle?: WriterTableCellStyle;

  /**
   * Optional header-cell style.
   */
  headerCellStyle?: WriterTableCellStyle;
}

/** A user-approved box in the page's displayed, bottom-left point space. */
export interface WriterPdfFlowSlot {
  pageId: string;
  pageIndex: number;
  rect: PdfRect;
  basis: { width: number; height: number; x: number; y: number; rotation: number; userUnit: number };
}

export interface WriterElementV2 {
  id: string;
  documentFingerprint: string;
  /**
   * Canonical page identity for PDF-overlay sessions.
   * Blank Writer documents intentionally keep pageIndex-only semantics.
   */
  pageId?: PageId;
  /**
   * Zero-based compatibility/render position. In PDF-overlay mode this is
   * derived from PageGraph when pageId is available.
   */
  pageIndex: number;

  type: WriterElementKind;
  rect: PdfRect;

  /**
   * Rich editor serialized state.
   * Future W5 should use Lexical JSON here.
   */
  editorStateJson?: string;
  plainText?: string;
  /** Derive continuation pages from this one editable blank-Writer story or table. */
  flowToPages?: boolean;
  /** Presence enables existing-PDF flow. Only the source owns editable text. */
  pdfFlowSlots?: WriterPdfFlowSlot[];
  pdfFlowBasis?: WriterPdfFlowSlot['basis'];


  tableData?: WriterTableData;
  imageAssetId?: string;
  /** Verified linear OCR math source. Serialize as math only while editable text still matches. */
  sourceEquationText?: string;
  /** Optional caption beneath a standalone image in editable DOCX output. */
  imageCaption?: string;
  /** Authored order within one source page and an optional manual break in Word. */
  docxOrder?: number;
  docxPageBreakBefore?: boolean;
  assetIds?: string[];
  review?: WriterReviewMetadata;

  callout?: {
    anchorPoint?: PdfPoint;
    leaderStyle: 'none' | 'line' | 'arrow';
    leaderColor: string;
    leaderWidth: number;
  };

  style: {
    backgroundColor?: string;
    borderColor?: string;
    borderWidth?: number;
    padding?: number;
    opacity?: number;
    zIndex: number;
    fontSize?: number;
    fontFamily?: string;
    textColor?: string;
  };

  createdAt: string;
  updatedAt: string;

  locked: boolean;
  hidden: boolean;
}
