import { sourcePageAlternativeText, sourceUnrepresentedText } from '../ocrPageSourceIndex';
import { tableRowsForCsv } from '../../writer-v2/table-pro/tableCsv';
import { importOcrTable } from '../ocrTableImport';
import { assertOcrOutput } from '../ocrOutputPolicy';
import type { OcrCorrection } from '../ocrCorrections';
import type { OcrRegion } from '../ocrRegionModel';
import type {
  OcrDocumentResult,
  OcrTableBlock,
} from '../types';
import { sortPageBlocksInReadingOrder } from '../layout/readingOrderSorter';
import {
  buildPhysicalExportEntries,
  formatCoverageMarker,
  projectOcrToMarkdownDocument,
  serializeTableBlockToMarkdown,
  type MarkdownExportAssetMode,
  type OcrMarkdownProjectionOptions,
  type ProjectedMarkdownBlock,
  type ProjectedMarkdownBlockKind,
  type ProjectedMarkdownCropCandidate,
  type ProjectedMarkdownDocument,
  type ProjectedMarkdownPage,
  type ProjectedMarkdownPageStats,
  type ProjectedZipCropRequest,
} from './ocrMarkdownProjection';

export {
  projectOcrToMarkdownDocument,
  type MarkdownExportAssetMode,
  type OcrMarkdownProjectionOptions,
  type ProjectedMarkdownBlock,
  type ProjectedMarkdownBlockKind,
  type ProjectedMarkdownCropCandidate,
  type ProjectedMarkdownDocument,
  type ProjectedMarkdownPage,
  type ProjectedMarkdownPageStats,
  type ProjectedZipCropRequest,
};

export interface OcrMarkdownExportOptions extends OcrMarkdownProjectionOptions {
  /**
   * Whether to include page divider comments/headers (e.g. "## Page 1").
   * Defaults to true if document has more than 1 page.
   */
  includePageHeaders?: boolean;
  /**
   * Whether to render detected tables as GitHub Flavored Markdown (GFM) tables.
   * Defaults to true.
   */
  includeTables?: boolean;
  /**
   * Whether to normalize special currency and directional glyphs (e.g. ₹, ▲, ▼).
   * Defaults to true.
   */
  normalizeGlyphs?: boolean;
  /**
   * Whether to include review markers for unverified equations and crop candidates.
   * Defaults to true.
   */
  includeReviewMarkers?: boolean;
  /**
   * Optional explicit corrections array for traceability and precedence.
   */
  corrections?: OcrCorrection[];
  /**
   * Optional document regions for Phase 5 crop/confirmation hooks.
   */
  regions?: OcrRegion[];
}

export interface OcrJsonExportOptions {
  /**
   * Whether to pretty-print JSON with 2-space indentation.
   * Defaults to true.
   */
  pretty?: boolean;
  /**
   * Whether to apply reading-order sorting to blocks before JSON serialization.
   * Defaults to true.
   */
  sortReadingOrder?: boolean;
  /**
   * Optional explicit corrections list to record correction IDs in exported AST metadata.
   */
  corrections?: OcrCorrection[];
}

export interface OcrTextExportOptions {
  /**
   * Whether to include page break banners (e.g. "=== Page 1 of N ===").
   * Defaults to true if document has more than 1 page.
   */
  includePageBanners?: boolean;
  /**
   * Whether to format tables with aligned space-padded columns.
   * Defaults to true.
   */
  alignTableColumns?: boolean;
}

/**
 * Exports an entire OCR document result into clean, formatted GitHub Flavored Markdown (GFM).
 * Headings are inferred or derived from block types, paragraphs follow natural reading order,
 * and tables are converted into markdown tables with column alignment.
 */
export function exportOcrToMarkdown(
  result: OcrDocumentResult,
  options: OcrMarkdownExportOptions = {},
): string {
  return projectOcrToMarkdownDocument(result, options).markdown;
}

/**
 * Formats a detected OCR table block into a GitHub Flavored Markdown (GFM) table.
 */
export function formatTableBlockToMarkdown(table: OcrTableBlock): string {
  return serializeTableBlockToMarkdown(table);
}

/**
 * Exports an OCR document result into a structured, validated JSON AST representation.
 */
export function exportOcrToJson(
  result: OcrDocumentResult,
  options: OcrJsonExportOptions = {},
): string {
  assertOcrOutput(result);
  if (!result) return '{}';

  const sortOrder = options.sortReadingOrder ?? true;
  const pretty = options.pretty ?? true;
  const entries = buildPhysicalExportEntries(result);

  const documentDiagnosticCorrectionIds = Array.from(
    new Set(
      [
        ...(result.diagnostics ?? [])
          .filter((d) => d.code === 'CORRECTION_APPLIED' && d.correctionId)
          .map((d) => d.correctionId!),
        ...(options.corrections ?? []).map((c) => c.id),
      ].filter(Boolean),
    ),
  );

  const exportPages = entries.map((entry) => {
    const rawPage = entry.page;
    const page = rawPage
      ? (sortOrder ? sortPageBlocksInReadingOrder(rawPage) : rawPage)
      : null;
    const pageCorrectionIds = Array.from(
      new Set(
        [
          ...(page?.diagnostics ?? [])
            .filter((d) => d.code === 'CORRECTION_APPLIED' && d.correctionId)
            .map((d) => d.correctionId!),
          ...(options.corrections ?? [])
            .filter((c) => c.pageIndex === entry.sourcePageIndex)
            .map((c) => c.id),
        ].filter(Boolean),
      ),
    );

    return {
      pageIndex: entry.sourcePageIndex,
      pageNumber: entry.pageNumber,
      pageId: page?.pageId ?? entry.outcome?.pageId,
      width: page?.width ?? 0,
      height: page?.height ?? 0,
      ...(page?.geometryProvenance ? { geometryProvenance: page.geometryProvenance } : {}),
      ...(page?.viewportTransform ? { viewportTransform: [...page.viewportTransform] } : {}),
      status:
        page?.status
        ?? (entry.outcome?.status === 'blank' ? 'complete' : 'failed'),
      ...(entry.outcome ? { coverageStatus: entry.outcome.status } : {}),
      ...(entry.outcome?.errorMessage ? { coverageReason: entry.outcome.errorMessage } : {}),
      ...(pageCorrectionIds.length > 0 ? { correctionIds: pageCorrectionIds } : {}),
      ...(page?.unlocatedText?.length ? { unlocatedText: page.unlocatedText } : {}),
      ...(entry.alternatives?.length?{sourceAlternatives:entry.alternatives}:{}),
      blocks: (page?.blocks ?? []).map((b, bIdx) => {
        const rect = b.rect ?? b.bbox ?? { x: 0, y: 0, width: 0, height: 0 };
        const base = {
          id: b.id ?? `block-${entry.sourcePageIndex}-${bIdx}`,
          readingOrderIndex: bIdx,
          type: b.type,
          ...(b.headingLevel?{headingLevel:b.headingLevel}:{}),
          ...(b.nativeFontSizePt?{nativeFontSizePt:b.nativeFontSizePt}:{}),
          ...(b.nativeTextRuns?.length&&b.nativeTextRuns.map(r=>r.text).join('')===b.text?{nativeTextRuns:b.nativeTextRuns}:{}),
          ...(b.wordIds?{wordIds:b.wordIds}:{}),
          text: b.text ?? '',
          confidence: b.confidence ?? 1.0,
          bbox: {
            x: rect.x ?? 0,
            y: rect.y ?? 0,
            width: rect.width ?? 0,
            height: rect.height ?? 0,
          },
        };

        if (b.type === 'table') {
          const t = b as OcrTableBlock;
          const rows = (t.rows ?? []).map((r) =>
            (r.cells ?? []).map((c) => ({
              id:c.id,
              text: c.text ?? '',
              ...(c.rowSpan?{rowSpan:c.rowSpan}:{}),
              ...(c.colSpan?{colSpan:c.colSpan}:{}),
              ...(c.runs?{runs:c.runs}:{}),
              ...(c.sourceRunIds?{sourceRunIds:c.sourceRunIds}:{}),
              confidence: c.confidence ?? 1.0,
              bbox: c.bbox ?? { x: 0, y: 0, width: 0, height: 0 },
            })),
          );
          let columnCount=rows.length>0?Math.max(...rows.map(r=>r.length)):0;
          try{if(rows.length)columnCount=importOcrTable(t,{viewportTransform:page?.viewportTransform}).data.columns.length;}catch{/* Preserve physical source rows in JSON even if logical import is unavailable. */}
          return {
            ...base,
            ...(t.readingWarnings?.length?{readingWarnings:t.readingWarnings}:{}),
            tableData: {
              rowCount: rows.length,
              columnCount,
              rows,
            },
          };
        }

        return base;
      }),
    };
  });

  const ast = {
    schemaVersion: 'pdfhub-ocr-ast-v1',
    documentFingerprint: result.documentFingerprint,
    pageCount: exportPages.length,
    confidenceSummary: (result as { confidenceSummary?: unknown }).confidenceSummary,
    ...(result.coverage ? { coverage: result.coverage } : {}),
    ...(documentDiagnosticCorrectionIds.length > 0
      ? { correctionIds: documentDiagnosticCorrectionIds }
      : {}),
    exportedAt: new Date().toISOString(),
    pages: exportPages,
  };

  return JSON.stringify(ast, null, pretty ? 2 : 0);
}

/**
 * Exports an OCR document result into clean formatted plain text.
 */
export function exportOcrToPlainText(
  result: OcrDocumentResult,
  options: OcrTextExportOptions = {},
): string {
  assertOcrOutput(result);
  const entries = buildPhysicalExportEntries(result);
  if (entries.length === 0) {
    return '';
  }

  const hasNonFirstOrIncomplete = entries.some(
    (entry) => entry.sourcePageIndex > 0 || Boolean(formatCoverageMarker(entry)),
  );
  const includeBanners =
    options.includePageBanners ?? (entries.length > 1 || hasNonFirstOrIncomplete);
  const isContiguousFromStart = entries.every((entry, idx) => entry.sourcePageIndex === idx);
  const alignColumns = options.alignTableColumns ?? true;
  const parts: string[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const marker = formatCoverageMarker(entry);

    if (includeBanners) {
      const banner = isContiguousFromStart
        ? `=== Page ${entry.pageNumber} of ${entries.length} ===\n`
        : `=== Page ${entry.pageNumber} (${i + 1} of ${entries.length}) ===\n`;
      parts.push(banner);
    }

    if (marker) {
      parts.push(`${marker.replace(/^> /, '')}`);
    }

    if (entry.page) {
      const page = sortPageBlocksInReadingOrder(entry.page);
      const blocks = page.blocks ?? [];
      for (const block of blocks) {
        if (block.type === 'table') {
          const textTable = formatTableBlockToPlainText(block as OcrTableBlock, alignColumns,page.viewportTransform);
          if (textTable) {
            parts.push(textTable);
          }
        } else {
          const text = block.text?.trim() ?? '';
          if (text) {
            parts.push(`${text}\n`);
          }
        }
      }
    }

    for(const [ordinal,alternative] of (entry.alternatives??[]).entries())parts.push('Conflicting source reading '+(ordinal+1)+' (review; not verified page content):',sourcePageAlternativeText(alternative));
    const unrepresented=entry.page?sourceUnrepresentedText(entry.page):[];
    if(unrepresented.length)parts.push('Unlocated OCR text (not positioned on the PDF):',...unrepresented);

    if (i < entries.length - 1 && includeBanners) {
      parts.push('\n');
    }
  }

  return parts.join('\n').trim();
}

/**
 * Formats a table block into aligned plain text with space gutters.
 */
function formatTableBlockToPlainText(table: OcrTableBlock, align: boolean,transform?:import('../types').OcrAffineTransform): string {
  if (!table.rows || table.rows.length === 0) return '';

  let matrix:string[][];
  try{matrix=tableRowsForCsv(importOcrTable(table,{viewportTransform:transform}).data).map(row=>row.map(cell=>cell??''));}
  catch{matrix=table.rows.map(row=>(row.cells??[]).map(c=>c.text??''));}

  const colCount = Math.max(...matrix.map((r) => r.length));
  if (colCount === 0) return '';

  if (!align) {
    return matrix.map((row) => row.join('\t')).join('\n') + '\n';
  }

  // Calculate maximum column widths
  const colWidths = Array.from({ length: colCount }, () => 0);
  for (const row of matrix) {
    for (let c = 0; c < row.length; c++) {
      colWidths[c] = Math.max(colWidths[c], row[c].length);
    }
  }

  const formattedRows = matrix.map((row) =>
    row
      .map((cell, c) => cell.padEnd(colWidths[c], ' '))
      .join('   '),
  );

  return `${formattedRows.join('\n')}\n`;
}
