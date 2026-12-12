import type {SourceMathProjection} from '../../../document-source/nativeMathProjection';
import type { WriterParagraphTypography } from '../richTextRenderer';
import type { WriterElementKind } from '../../types';

export type PortableTextAlignment = 'left' | 'center' | 'right' | 'justify';
export type PortableHeadingTag = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
export type PortableListType = 'bullet' | 'number' | 'check';

export interface PortableTextStyle {
  script?: 'super' | 'sub' | 'normal';
  bold?: boolean;
  explicitWeight?: boolean;
  smallCaps?: boolean;
  letterSpacing?: number;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  fontFamily?: string;
  fontSize?: number;
  color?: string;
  backgroundColor?: string;
}

export interface PortableInlineText {
  text: string;
  style: PortableTextStyle;
  /** HTTP/HTTPS URL when this run should become a hyperlink. */
  href?: string;
}

export interface PortableBlockSource {
  /** Source-layout only, measured physical column membership. */
  sourceColumn?:0|1;
  elementId?: string;
  elementType?: WriterElementKind;
  pageIndex?: number;
}

export interface PortableParagraphBlock extends PortableBlockSource {
  type: 'paragraph';
  /** Verified linear source equation; ordinary paragraphs do not set this. */
  equationText?: string;
  sourceMath?:SourceMathProjection;
  sourceRightIndent?: number;
  /** Source-derived spacing must expand to fit Word glyphs. */
  sourceLineMinimum?:boolean;
  /** Measured gap after a physical page break, not ordinary paragraph spacing. */
  sourceLeadingClearance?:number;
  direction?: 'rtl'|'ltr';
  typography?: WriterParagraphTypography;
  alignment?: PortableTextAlignment;
  indent?: number;
  children: PortableInlineText[];
}

export interface PortableHeadingBlock extends PortableBlockSource {
  type: 'heading';
  sourceRightIndent?: number;
  sourceLineMinimum?:boolean;
  /** Measured gap after a physical page break, not ordinary paragraph spacing. */
  sourceLeadingClearance?:number;
  typography?: WriterParagraphTypography;
  tag: PortableHeadingTag;
  direction?: 'rtl'|'ltr';
  alignment?: PortableTextAlignment;
  children: PortableInlineText[];
}

export interface PortableListBlock extends PortableBlockSource {
  type: 'list';
  listType: PortableListType;
  items: Array<{
    indent?: number;
    checked?: boolean;
    children: PortableInlineText[];
  }>;
}

export type PortableTableHorizontalAlignment =
  | 'left'
  | 'center'
  | 'right'
  | 'justify';

export type PortableTableVerticalAlignment =
  | 'top'
  | 'middle'
  | 'bottom';

export type PortableTableBorderStyle =
  | 'none'
  | 'single'
  | 'dashed'
  | 'dotted'
  | 'double';

export interface PortableTableBorder {
  style?: PortableTableBorderStyle;
  color?: string;
  width?: number;
}

export interface PortableTableCellStyle {
  alignment?: PortableTableHorizontalAlignment;
  verticalAlign?: PortableTableVerticalAlignment;

  fontFamily?: string;
  fontSize?: number;
  textColor?: string;

  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;

  backgroundColor?: string;
  padding?: number;
  /** Independently measured source text inset, used by physical-layout export. */
  sourceInsets?:Partial<Record<'top'|'bottom'|'left'|'right',number>>;
  /** Physical-layout alignment can differ from inferred editable flow alignment. */
  sourceAlignment?:'left'|'center'|'right';

  borders?: {
    top?: PortableTableBorder;
    right?: PortableTableBorder;
    bottom?: PortableTableBorder;
    left?: PortableTableBorder;
  };
}

export interface PortableTableBlock extends PortableBlockSource {
  type: 'table';
  /** Measured logical column widths in points, including covered grid slots. */
  columnWidths?: number[];
  /** Source-layout mode only: measured outer table width and indentation. */
  sourceWidth?:number;
  sourceIndent?:number;
  sourceBefore?:number;
  rows: Array<{
    repeatHeader?: boolean;
    cantSplit?: boolean;
    keepWithNext?: boolean;
    minHeight?: number;
    cells: Array<{
      children: PortableExportBlock[];
      colSpan?: number;
      rowSpan?: number;

      /**
       * Width hint in Writer/PDF points.
       */
      width?: number;

      style?: PortableTableCellStyle;
    }>;
  }>;
}

export interface PortableImageBlock extends PortableBlockSource {
  /** Keep the immediately following, independently styled source caption with this image. */
  keepWithSourceCaption?:boolean;
  sourceIndent?:number;
  sourceBefore?:number;
  /** Physical page-relative position for independently placed leading images. */
  sourceAnchor?:{x:number;y:number};
  type: 'image';

  /**
   * Existing WriterAssetRecordV2 id for imageBox / attached assets.
   * Prefer this for Writer V2 image boxes.
   */
  assetId?: string;

  /**
   * Existing rich text inline image source, commonly a data URL.
   * Kept for compatibility with richTextRenderer inline-image blocks.
   */
  src?: string;

  altText?: string;
  width?: number | 'inherit';
  height?: number | 'inherit';
  caption?: string;
}

export interface PortablePageBreakBlock extends PortableBlockSource {
  type: 'pageBreak';
  fromPageIndex: number;
  toPageIndex: number;
}

export type PortableExportBlock =
  | PortableParagraphBlock
  | PortableHeadingBlock
  | PortableListBlock
  | PortableTableBlock
  | PortableImageBlock
  | PortablePageBreakBlock;

export type WriterDocxDiagnosticLevel = 'info' | 'warning' | 'error';

export type WriterDocxDiagnosticCode =
  | 'EMPTY_DOCUMENT'
  | 'HIDDEN_ELEMENT_SKIPPED'
  | 'INVALID_EDITOR_STATE'
  | 'PLAIN_TEXT_FALLBACK_USED'
  | 'UNKNOWN_ELEMENT_TYPE'
  | 'INVALID_TABLE_DATA'
  | 'MISSING_IMAGE_ASSET'
  | 'INLINE_IMAGE_SRC_USED'
  | 'FIGURE_LAYOUT_UNSAFE'
  | 'UNSUPPORTED_DOCX_FEATURE';

export interface WriterDocxExportDiagnostic {
  level: WriterDocxDiagnosticLevel;
  code: WriterDocxDiagnosticCode;
  message: string;
  elementId?: string;
  elementType?: WriterElementKind;
  pageIndex?: number;
}

export interface WriterDocxPortableBlockResult {
  blocks: PortableExportBlock[];
  diagnostics: WriterDocxExportDiagnostic[];
  exportedElementCount: number;
  skippedHiddenElementCount: number;
  fatal: boolean;
}
