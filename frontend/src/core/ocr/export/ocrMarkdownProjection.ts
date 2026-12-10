import { indexOcrSourcePages, resolveOcrSourcePageIndex, sourcePageAlternativeText, sourceUnrepresentedText } from '../ocrPageSourceIndex';
import { assertOcrOutput } from '../ocrOutputPolicy';
import type { PageGraph, PageId, PageNode } from '../../pages/types';
import type { PdfRect } from '../../writer-v2/types';
import type { OcrCorrection, OcrCorrectionTargetType } from '../ocrCorrections';
import { hasUsableOcrPageText, isKnownBlankOcrPage } from '../ocrCoverage';
import {
  isOcrRegionResolvedEquation,
  type OcrRegion,
  type OcrRegionExportMark,
} from '../ocrRegionModel';
import { cloneOcrAffineTransform, projectRectWithAffineTransform } from '../ocrViewportGeometry';
import { sortPageBlocksInReadingOrder } from '../layout/readingOrderSorter';
import { validateRectangularOcrTable } from '../tables/ocrTableDetector';
import { OCR_RULED_TABLE_REVIEW_SOURCE } from '../tables/ocrRuledTableEvidence';
import type {
  OcrAffineTransform,
  OcrAnyBlock,
  OcrBlock,
  OcrDocumentResult,
  OcrLine,
  OcrPageCoverageEntry,
  OcrPageResult,
  OcrTableBlock,
  OcrWord,
} from '../types';

export type ProjectedMarkdownBlockKind =
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'caption'
  | 'table'
  | 'equation-confirmed'
  | 'equation-review'
  | 'complex-table-review'
  | 'figure-review'
  | 'coverage-marker';

export type MarkdownExportAssetMode = 'standalone' | 'zip';

export interface OcrMarkdownProjectionOptions {
  /**
   * Whether to include page divider headers (e.g. "## Page 1").
   * Defaults to true if document has more than 1 page or non-first/incomplete pages.
   */
  includePageHeaders?: boolean;
  /**
   * Whether to render valid rectangular tables as GFM tables.
   * Defaults to true.
   */
  includeTables?: boolean;
  /**
   * Preserved option from markdown export API.
   * Defaults to true.
   */
  normalizeGlyphs?: boolean;
  /**
   * Whether to include explicit review markers for unverified equations, figures,
   * and one-row / mixed-content regions eligible for Phase 5 source crops.
   * Defaults to true.
   */
  includeReviewMarkers?: boolean;
  /**
   * Controls whether unresolved Phase 5 marked regions render standalone markers
   * (`'standalone'`, default) or deterministic `assets/page-<N>-<ord>.png` links (`'zip'`).
   */
  assetMode?: MarkdownExportAssetMode;
  /**
   * Optional explicit corrections list (supplementing `CORRECTION_APPLIED` diagnostics).
   */
  corrections?: OcrCorrection[];
  /**
   * Optional document regions for Phase 5 crop/confirmation hooks.
   */
  regions?: OcrRegion[];
  /**
   * Optional PageGraph used to remap `region.pageId` to current physical page indexes.
   */
  pageGraph?: PageGraph<PageNode> | null;
}

export interface ProjectedZipCropRequest {
  id: string;
  regionId: string;
  kind: OcrRegionExportMark;
  pageIndex: number;
  pageNumber: number;
  pageId?: PageId;
  bbox: PdfRect;
  geometryProvenance?: OcrRegion['geometryProvenance'];
  ordinal: number;
  assetPath: string;
  altText: string;
  label?: string;
}

export interface ProjectedMarkdownCropCandidate {
  id: string;
  kind: 'equation' | 'figure' | 'complex-table';
  pageIndex: number;
  pageNumber: number;
  pageId?: PageId;
  bbox: PdfRect;
  sourceBlockIds: string[];
  sourceLineIds: string[];
  correctionIds: string[];
  reason: string;
  sourceText: string;
  regionId?: string;
  assetPath?: string;
}

export interface ProjectedMarkdownBlock {
  id: string;
  kind: ProjectedMarkdownBlockKind;
  level?: number;
  markdown: string;
  rawText: string;
  pageIndex: number;
  pageNumber: number;
  pageId?: PageId;
  bbox?: PdfRect;
  sourceBlockIds: string[];
  sourceLineIds: string[];
  sourceWordIds: string[];
  correctionIds: string[];
  tableData?: OcrTableBlock;
  cropCandidate?: ProjectedMarkdownCropCandidate;
  regionId?: string;
  assetPath?: string;
}

export interface ProjectedMarkdownPageStats {
  headings: number;
  paragraphs: number;
  lists: number;
  captions: number;
  tables: number;
  reviewMarkers: number;
  confirmedEquations: number;
  verifiedEquations?: number;
  unresolvedMarkedRegions?: number;
}

export interface ProjectedMarkdownPage {
  pageIndex: number;
  pageNumber: number;
  pageId?: PageId;
  geometryProvenance?: OcrPageResult['geometryProvenance'];
  viewportTransform?: OcrAffineTransform;
  coverageStatus?: OcrPageCoverageEntry['status'];
  blocks: ProjectedMarkdownBlock[];
  cropCandidates: ProjectedMarkdownCropCandidate[];
  zipCrops: ProjectedZipCropRequest[];
  markdown: string;
  stats: ProjectedMarkdownPageStats;
}

export interface ProjectedMarkdownDocument {
  schemaVersion: 'pdfhub-ocr-markdown-projection-v1';
  documentFingerprint: string;
  includePageHeaders: boolean;
  pages: ProjectedMarkdownPage[];
  cropCandidates: ProjectedMarkdownCropCandidate[];
  zipCrops: ProjectedZipCropRequest[];
  markdown: string;
  stats: ProjectedMarkdownPageStats & {
    pageCount: number;
    cropCandidates: number;
    verifiedEquations: number;
    unresolvedMarkedRegions: number;
  };
}

export interface PhysicalExportPageEntry {
  sourcePageIndex: number;
  pageNumber: number;
  page: OcrPageResult | null;
  outcome: OcrPageCoverageEntry | null;
  alternatives?: OcrPageResult[];
}

interface EffectiveLine {
  id: string;
  text: string;
  displayRect: PdfRect;
  rawRect: PdfRect;
  wordIds: string[];
  correctionIds: string[];
}

interface PageCorrectionMaps {
  blockTargetIds: Set<string>;
  lineTargetIds: Set<string>;
  wordTargetIds: Set<string>;
  cellTargetIds: Set<string>;
  correctionIdsByTargetId: Map<string, string[]>;
  blockTextOverrides: Map<string, string>;
  lineTextOverrides: Map<string, string>;
  wordTextOverrides: Map<string, string>;
  cellTextOverrides: Map<string, string>;
}

const MATH_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'because', 'between', 'body', 'bodies',
  'by', 'called', 'consider', 'each', 'find', 'for', 'force', 'from', 'if', 'in',
  'into', 'is', 'it', 'its', 'mass', 'masses', 'of', 'on', 'or', 'other', 'particle',
  'particles', 'point', 'shown', 'sphere', 'system', 'that', 'the', 'their', 'then',
  'this', 'to', 'two', 'was', 'we', 'where', 'which', 'with',
]);

const SECTION_HEADING_PREFIX_RE = /^(?:\d+(?:\.\d+)+\.?|\b(?:chapter|section|unit|appendix|summary|concepts|exercises|questions|answers)\b)/i;
const CAPTION_LINE_RE = /^(?:fig(?:ure)?\.?|table|illustration)\s*(?:\d+(?:\.\d+)*[a-z]?|[ivx]+)?(?:\s*[:.\-–]|\s+\S)/i;
const BULLET_LIST_RE = /^([•◦▪▫–—*\-+])\s+(.+)$/;
const ORDERED_LIST_RE = /^(\(?\d{1,3}[.)]|\([a-zA-Z]\)|[a-zA-Z]\))\s+(.+)$/;
const MATH_OPERATOR_RE = /[=∝≈≠≤≥±×÷√∑∫]/;

export function buildPhysicalExportEntries(
  result: OcrDocumentResult | null | undefined,
): PhysicalExportPageEntry[] {
  if (!result) {
    return [];
  }

  const {byIndex:pageMap,alternatives}=indexOcrSourcePages(result.pages ?? []);

  const outcomeMap = new Map<number, OcrPageCoverageEntry>();
  for (const outcome of result.coverage?.outcomes ?? []) {
    if (Number.isInteger(outcome.pageIndex) && outcome.pageIndex >= 0) {
      outcomeMap.set(outcome.pageIndex, outcome);
    }
  }

  const indexSet = new Set<number>([...pageMap.keys(), ...outcomeMap.keys()]);
  const sortedIndexes = Array.from(indexSet).sort((a, b) => a - b);

  return sortedIndexes.map((sourcePageIndex) => ({
    sourcePageIndex,
    pageNumber: sourcePageIndex + 1,
    page: pageMap.get(sourcePageIndex) ?? null,
    outcome: outcomeMap.get(sourcePageIndex) ?? null,
    ...(alternatives.has(sourcePageIndex)?{alternatives:alternatives.get(sourcePageIndex)}:{}),
  }));
}

export function formatCoverageMarker(entry: PhysicalExportPageEntry): string | null {
  const { outcome, page, pageNumber } = entry;
  const reasonSuffix = outcome?.errorMessage ? `: ${escapeInlineMarkdownText(outcome.errorMessage)}` : '';

  if (outcome) {
    if (outcome.status === 'blank') {
      return `> [Page ${pageNumber} — Blank source page (no visible text or graphics).]`;
    }
    if (outcome.status === 'timed-out') {
      return `> [Page ${pageNumber} — Incomplete (OCR timed out${reasonSuffix}).]`;
    }
    if (outcome.status === 'cancelled') {
      return `> [Page ${pageNumber} — Incomplete (OCR cancelled before completion${reasonSuffix}).]`;
    }
    if (outcome.status === 'failed') {
      return `> [Page ${pageNumber} — Incomplete (OCR failed${reasonSuffix}).]`;
    }
    if (outcome.status === 'pending') {
      return `> [Page ${pageNumber} — Incomplete (OCR missing / not run${reasonSuffix}).]`;
    }
  }

  if (page && isKnownBlankOcrPage(page) && !hasUsableOcrPageText(page)) {
    return `> [Page ${pageNumber} — Blank source page (no visible text or graphics).]`;
  }

  if (page && page.status === 'failed' && !hasUsableOcrPageText(page)) {
    const errMsg = page.diagnostics?.find((d) => d.level === 'error')?.message;
    const escapedErr = errMsg ? `: ${escapeInlineMarkdownText(errMsg)}` : '';
    return `> [Page ${pageNumber} — Incomplete (OCR failed${escapedErr}).]`;
  }

  if (!page) {
    return `> [Page ${pageNumber} — Incomplete (OCR page output missing).]`;
  }

  return null;
}

/**
 * Escapes Markdown metacharacters inside inline OCR text so literal pipes,
 * brackets, asterisks, backticks, HTML tags, backslashes, or raw LaTeX delimiters
 * cannot alter Markdown semantics.
 */
export function escapeInlineMarkdownText(
  text: string,
  options: { escapeUnverifiedMathDelimiters?: boolean } = {},
): string {
  const escapeMath = options.escapeUnverifiedMathDelimiters ?? true;
  const singleLine = text.replace(/\r?\n/g, ' ');
  const rawDollarCount = (singleLine.match(/\$/g) ?? []).length;
  const shouldEscapeSingleDollar =
    escapeMath && (rawDollarCount >= 2 || /\$(?=[A-Za-z{\\(])/.test(singleLine));

  return singleLine.replace(/(\$\$)|([\\|`*_<>[\]$])|(~~)/g, (match, doubleDollar, special, doubleTilde) => {
    if (doubleDollar) {
      return escapeMath ? '\\$\\$' : '$$';
    }
    if (doubleTilde) {
      return '\\~\\~';
    }
    if (special === '$') {
      return shouldEscapeSingleDollar ? '\\$' : '$';
    }
    return special ? `\\${special}` : match;
  });
}

/**
 * Escapes leading line constructs (ATX `#`, unordered `- ` / `+ `, ordered `1. `,
 * or horizontal rule `---`) when rendering plain body/caption text that was not
 * classified as a Markdown block container.
 */
export function escapeMarkdownLinePrefix(escapedInlineText: string): string {
  return escapedInlineText
    .replace(/^(\s*)(#{1,6})(?=\s|$)/, '$1\\$2')
    .replace(/^(\s*)([-+])(\s+)/, '$1\\$2$3')
    .replace(/^(\s*)(-{3,})(\s*)$/, '$1\\$2$3')
    .replace(/^(\s*\d{1,4})([.)])(\s+)/, '$1\\$2$3');
}

export function escapeMarkdownParagraphText(text: string): string {
  return escapeMarkdownLinePrefix(escapeInlineMarkdownText(text));
}

export function escapeTableCellText(text: string): string {
  return escapeInlineMarkdownText(text.replace(/\s+/g, ' ').trim());
}

/**
 * Projects a complete (optionally corrected) OCR document into structured Markdown blocks
 * while preserving reading order, recognition IDs, correction IDs, and Phase 5 crop candidates.
 */
export function projectOcrToMarkdownDocument(
  result: OcrDocumentResult,
  options: OcrMarkdownProjectionOptions = {},
): ProjectedMarkdownDocument {
  assertOcrOutput(result);
  const assetMode: MarkdownExportAssetMode = options.assetMode ?? 'standalone';
  const regions = options.regions ?? [];
  const markedRegionsByPage = resolveMarkedRegionsByPage(result, regions, options.pageGraph);
  const baseEntries = buildPhysicalExportEntries(result);

  const hasCoverageMetadata = Boolean(result?.coverage?.outcomes?.length);
  const hasDocumentOcrData = Boolean(result?.pages?.length) || hasCoverageMetadata;
  const entries: PhysicalExportPageEntry[] = [...baseEntries];

  if (!hasCoverageMetadata && markedRegionsByPage.size > 0) {
    const existingIndexes = new Set(entries.map((entry) => entry.sourcePageIndex));
    const missingPageIndexes = Array.from(markedRegionsByPage.keys())
      .filter((pageIdx) => !existingIndexes.has(pageIdx))
      .sort((a, b) => a - b);
    for (const pageIdx of missingPageIndexes) {
      const firstRegion = markedRegionsByPage.get(pageIdx)?.[0];
      entries.push({
        sourcePageIndex: pageIdx,
        pageNumber: pageIdx + 1,
        page: null,
        outcome: null,
        ...(firstRegion?.pageId ? { regionPageId: firstRegion.pageId } : {}),
      } as PhysicalExportPageEntry & { regionPageId?: PageId });
    }
    entries.sort((a, b) => a.sourcePageIndex - b.sourcePageIndex);
  }

  if (entries.length === 0) {
    return {
      schemaVersion: 'pdfhub-ocr-markdown-projection-v1',
      documentFingerprint: result?.documentFingerprint ?? '',
      includePageHeaders: false,
      pages: [],
      cropCandidates: [],
      zipCrops: [],
      markdown: '',
      stats: {
        pageCount: 0,
        headings: 0,
        paragraphs: 0,
        lists: 0,
        captions: 0,
        tables: 0,
        reviewMarkers: 0,
        confirmedEquations: 0,
        cropCandidates: 0,
        verifiedEquations: 0,
        unresolvedMarkedRegions: 0,
      },
    };
  }

  const getMarkerForEntry = (entry: PhysicalExportPageEntry): string | null => {
    const pageMarkedCount = markedRegionsByPage.get(entry.sourcePageIndex)?.length ?? 0;
    if (!hasDocumentOcrData && pageMarkedCount > 0 && !entry.page && !entry.outcome) {
      return null;
    }
    return formatCoverageMarker(entry);
  };

  const hasNonFirstOrIncomplete = entries.some(
    (entry) => entry.sourcePageIndex > 0 || Boolean(getMarkerForEntry(entry)),
  );
  const includePageHeaders =
    options.includePageHeaders ?? (entries.length > 1 || hasNonFirstOrIncomplete);
  const includeTables = options.includeTables ?? true;
  const includeReviewMarkers = options.includeReviewMarkers ?? true;

  const projectedPages: ProjectedMarkdownPage[] = [];
  const allCropCandidates: ProjectedMarkdownCropCandidate[] = [];
  const allZipCrops: ProjectedZipCropRequest[] = [];
  const mdParts: string[] = [];

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const markerText = getMarkerForEntry(entry);
    const projectedPage = projectSinglePage({
      document: result,
      entry,
      coverageMarker: markerText,
      includePageHeaders,
      includeTables,
      includeReviewMarkers,
      assetMode,
      corrections: options.corrections ?? [],
      regions: markedRegionsByPage.get(entry.sourcePageIndex) ?? [],
    });

    projectedPages.push(projectedPage);
    allCropCandidates.push(...projectedPage.cropCandidates);
    allZipCrops.push(...projectedPage.zipCrops);

    if (includePageHeaders) {
      mdParts.push(`## Page ${projectedPage.pageNumber}\n`);
    }
    if (projectedPage.markdown) {
      mdParts.push(`${projectedPage.markdown}\n`);
    }
    if (i < entries.length - 1 && includePageHeaders) {
      mdParts.push('---\n');
    }
  }

  const stats = projectedPages.reduce(
    (acc, page) => ({
      pageCount: acc.pageCount + 1,
      headings: acc.headings + page.stats.headings,
      paragraphs: acc.paragraphs + page.stats.paragraphs,
      lists: acc.lists + page.stats.lists,
      captions: acc.captions + page.stats.captions,
      tables: acc.tables + page.stats.tables,
      reviewMarkers: acc.reviewMarkers + page.stats.reviewMarkers,
      confirmedEquations: acc.confirmedEquations + page.stats.confirmedEquations,
      cropCandidates: acc.cropCandidates + page.cropCandidates.length,
      verifiedEquations: acc.verifiedEquations + (page.stats.verifiedEquations ?? 0),
      unresolvedMarkedRegions: acc.unresolvedMarkedRegions + page.zipCrops.length,
    }),
    {
      pageCount: 0,
      headings: 0,
      paragraphs: 0,
      lists: 0,
      captions: 0,
      tables: 0,
      reviewMarkers: 0,
      confirmedEquations: 0,
      cropCandidates: 0,
      verifiedEquations: 0,
      unresolvedMarkedRegions: 0,
    },
  );

  return {
    schemaVersion: 'pdfhub-ocr-markdown-projection-v1',
    documentFingerprint: result?.documentFingerprint ?? '',
    includePageHeaders,
    pages: projectedPages,
    cropCandidates: allCropCandidates,
    zipCrops: allZipCrops,
    markdown: mdParts.join('\n').trim(),
    stats,
  };
}

interface NormalizedMarkedRegion {
  region: OcrRegion;
  exportMark: OcrRegionExportMark;
  resolvedEquation: boolean;
  pageIndex: number;
  pageId?: PageId;
  comparisonRect: PdfRect;
}

type PageProjectionSlot =
  | { kind: 'block'; block: ProjectedMarkdownBlock }
  | { kind: 'region'; regionId: string };

function projectSinglePage(input: {
  document: OcrDocumentResult;
  entry: PhysicalExportPageEntry;
  coverageMarker: string | null;
  includeTables: boolean;
  includePageHeaders: boolean;
  includeReviewMarkers: boolean;
  assetMode: MarkdownExportAssetMode;
  corrections: OcrCorrection[];
  regions: OcrRegion[];
}): ProjectedMarkdownPage {
  const { entry, coverageMarker } = input;
  const pageBlocks: ProjectedMarkdownBlock[] = [];

  if (coverageMarker) {
    pageBlocks.push({
      id: `coverage-${entry.sourcePageIndex}`,
      kind: 'coverage-marker',
      markdown: coverageMarker,
      rawText: coverageMarker,
      pageIndex: entry.sourcePageIndex,
      pageNumber: entry.pageNumber,
      pageId: entry.outcome?.pageId ?? entry.page?.pageId,
      sourceBlockIds: [],
      sourceLineIds: [],
      sourceWordIds: [],
      correctionIds: [],
    });
  }

  const orderedPage = entry.page ? sortPageBlocksInReadingOrder(entry.page) : null;
  const viewportTransform = cloneOcrAffineTransform(orderedPage?.viewportTransform);
  const markedRegions = input.regions
    .filter((r): r is OcrRegion & { exportMark: OcrRegionExportMark } => Boolean(r.exportMark))
    .map<NormalizedMarkedRegion>((region) => ({
      region,
      exportMark: region.exportMark,
      resolvedEquation: isOcrRegionResolvedEquation(region),
      pageIndex: entry.sourcePageIndex,
      pageId: region.pageId ?? orderedPage?.pageId ?? entry.outcome?.pageId,
      comparisonRect: getComparisonRectForRegion(region, viewportTransform),
    }))
    .sort(
      (a, b) =>
        a.comparisonRect.y - b.comparisonRect.y
        || a.comparisonRect.x - b.comparisonRect.x
        || a.region.id.localeCompare(b.region.id),
    );

  const zipCrops: ProjectedZipCropRequest[] = [];
  let verifiedEquationsCount = 0;

  if (orderedPage && markedRegions.length === 0) {
    const corrMaps = buildPageCorrectionMaps(
      input.document,
      orderedPage,
      input.corrections,
      entry.sourcePageIndex,
    );
    const wordMap = new Map((orderedPage.words ?? []).map((w) => [w.id, w]));
    const ownedLinesByBlockId = assignPageLinesToBlocks(orderedPage);
    const isBottomLeftWithoutTransform =
      !viewportTransform
      && (orderedPage.geometryProvenance === 'pdf-user-space-v2' || Boolean(orderedPage.orientationDeg));

    for (const block of orderedPage.blocks ?? []) {
      const projected = projectSingleOcrBlock({
        block,
        page: orderedPage,
        pageIndex: entry.sourcePageIndex,
        pageNumber: entry.pageNumber,
        includeTables: input.includeTables,
        includeReviewMarkers: input.includeReviewMarkers,
        allowVerticalGapSplit: !isBottomLeftWithoutTransform,
        corrMaps,
        wordMap,
        ownedLines: ownedLinesByBlockId.get(block.id) ?? [],
        viewportTransform,
        regions: input.regions,
      });
      pageBlocks.push(...projected);
    }

    const consolidated = consolidatePageBlocks({
      blocks: pageBlocks,
      page: orderedPage,
      pageIndex: entry.sourcePageIndex,
      pageNumber: entry.pageNumber,
      viewportTransform,
      includeReviewMarkers: input.includeReviewMarkers,
      canUseVerticalDisplayGap: !isBottomLeftWithoutTransform,
    });

    pageBlocks.splice(0, pageBlocks.length, ...consolidated);
  } else if (markedRegions.length > 0) {
    const slots: PageProjectionSlot[] = pageBlocks.map((block) => ({ kind: 'block', block }));
    const anchoredRegionIds = new Set<string>();

    if (orderedPage) {
      const corrMaps = buildPageCorrectionMaps(
        input.document,
        orderedPage,
        input.corrections,
        entry.sourcePageIndex,
      );
      const wordMap = new Map((orderedPage.words ?? []).map((w) => [w.id, w]));
      const ownedLinesByBlockId = assignPageLinesToBlocks(orderedPage);
      const isBottomLeftWithoutTransform =
        !viewportTransform
        && (orderedPage.geometryProvenance === 'pdf-user-space-v2' || Boolean(orderedPage.orientationDeg));

      for (const block of orderedPage.blocks ?? []) {
        const blockSlots = projectSingleOcrBlockWithMarkedRegions({
          block,
          page: orderedPage,
          pageIndex: entry.sourcePageIndex,
          pageNumber: entry.pageNumber,
          includeTables: input.includeTables,
          includeReviewMarkers: input.includeReviewMarkers,
          allowVerticalGapSplit: !isBottomLeftWithoutTransform,
          corrMaps,
          wordMap,
          ownedLines: ownedLinesByBlockId.get(block.id) ?? [],
          viewportTransform,
          markedRegions,
          anchoredRegionIds,
        });
        slots.push(...blockSlots);
      }
    }

    // Consolidate contiguous runs of non-region blocks cleanly
    const consolidatedSlots = consolidateSlotRuns({
      slots,
      page: orderedPage,
      pageIndex: entry.sourcePageIndex,
      pageNumber: entry.pageNumber,
      viewportTransform,
      includeReviewMarkers: input.includeReviewMarkers,
      markedRegions,
    });

    // Insert any un-anchored marked regions (e.g. textless figure diagram or page with no OCR blocks)
    // into their true display reading order position.
    for (const regionMeta of markedRegions) {
      if (anchoredRegionIds.has(regionMeta.region.id)) {
        continue;
      }
      const insertIdx = findSlotReadingOrderInsertIndex(
        consolidatedSlots,
        regionMeta,
        orderedPage,
        viewportTransform,
      );
      consolidatedSlots.splice(insertIdx, 0, { kind: 'region', regionId: regionMeta.region.id });
      anchoredRegionIds.add(regionMeta.region.id);
    }

    const regionMap = new Map(markedRegions.map((m) => [m.region.id, m]));
    let nextCropOrdinal = 1;
    const finalBlocks: ProjectedMarkdownBlock[] = [];

    for (const slot of consolidatedSlots) {
      if (slot.kind === 'block') {
        finalBlocks.push(slot.block);
        continue;
      }

      const meta = regionMap.get(slot.regionId);
      if (!meta) continue;
      if (meta.resolvedEquation) {
        verifiedEquationsCount += 1;
        finalBlocks.push(buildProjectedMarkedRegionBlock({
          meta,
          assetMode: input.assetMode,
          pageNumber: entry.pageNumber,
        }).block);
      } else {
        const ordinal = nextCropOrdinal++;
        const built = buildProjectedMarkedRegionBlock({
          meta,
          assetMode: input.assetMode,
          pageNumber: entry.pageNumber,
          cropOrdinal: ordinal,
        });
        finalBlocks.push(built.block);
        if (built.zipCrop) {
          zipCrops.push(built.zipCrop);
        }
      }
    }

    pageBlocks.splice(0, pageBlocks.length, ...finalBlocks);
  }

  const unrepresented=orderedPage?sourceUnrepresentedText(orderedPage):[];
  if (orderedPage&&unrepresented.length) {
    const rawText = unrepresented.join('\n');
    pageBlocks.push({
      id: `unlocated-${entry.sourcePageIndex}`, kind: 'paragraph', rawText,
      markdown: `**Unlocated OCR text (not positioned on the PDF):**\n\n${unrepresented.map(escapeMarkdownParagraphText).join('\n\n')}`,
      pageIndex: entry.sourcePageIndex, pageNumber: entry.pageNumber, pageId: orderedPage.pageId,
      sourceBlockIds: [], sourceLineIds: [], sourceWordIds: [], correctionIds: [],
    });
  }

  for(const [i,alternative] of (entry.alternatives??[]).entries()){
    const rawText=sourcePageAlternativeText(alternative);
    const label='Conflicting source reading '+(i+1)+' (review; not verified page content)';
    pageBlocks.push({id:'source-alternative-'+entry.sourcePageIndex+'-'+i,kind:'paragraph',rawText,
      markdown:'**'+label+':**\n\n'+escapeMarkdownParagraphText(rawText),pageIndex:entry.sourcePageIndex,
      pageNumber:entry.pageNumber,sourceBlockIds:[],sourceLineIds:[],sourceWordIds:[],correctionIds:[]});
  }
  const cropCandidates = pageBlocks
    .map((b) => b.cropCandidate)
    .filter((c): c is ProjectedMarkdownCropCandidate => Boolean(c));

  const stats: ProjectedMarkdownPageStats = {
    headings: 0,
    paragraphs: 0,
    lists: 0,
    captions: 0,
    tables: 0,
    reviewMarkers: 0,
    confirmedEquations: 0,
    verifiedEquations: verifiedEquationsCount,
    unresolvedMarkedRegions: zipCrops.length,
  };

  for (const b of pageBlocks) {
    if (b.kind === 'heading') stats.headings += 1;
    else if (b.kind === 'paragraph') stats.paragraphs += 1;
    else if (b.kind === 'list') stats.lists += 1;
    else if (b.kind === 'caption') stats.captions += 1;
    else if (b.kind === 'table') stats.tables += 1;
    else if (b.kind === 'equation-confirmed') stats.confirmedEquations += 1;
    else if (
      b.kind === 'equation-review'
      || b.kind === 'complex-table-review'
      || b.kind === 'figure-review'
    ) {
      stats.reviewMarkers += 1;
    }
  }

  const markdown = pageBlocks
    .map((b) => b.markdown.trim())
    .filter(Boolean)
    .join('\n\n');

  return {
    pageIndex: entry.sourcePageIndex,
    pageNumber: entry.pageNumber,
    pageId:
      entry.page?.pageId
      ?? entry.outcome?.pageId
      ?? markedRegions[0]?.pageId
      ?? (entry as PhysicalExportPageEntry & { regionPageId?: PageId }).regionPageId,
    geometryProvenance: orderedPage?.geometryProvenance ?? entry.page?.geometryProvenance,
    viewportTransform: cloneOcrAffineTransform(orderedPage?.viewportTransform ?? entry.page?.viewportTransform),
    coverageStatus: entry.outcome?.status,
    blocks: pageBlocks,
    cropCandidates,
    zipCrops,
    markdown,
    stats,
  };
}

function buildPageCorrectionMaps(
  document: OcrDocumentResult,
  page: OcrPageResult,
  explicitCorrections: OcrCorrection[],
  pageIndex: number,
): PageCorrectionMaps {
  const blockIdsOnPage = new Set((page.blocks ?? []).map((b) => b.id));
  const lineIdsOnPage = new Set((page.lines ?? []).map((l) => l.id));
  const wordIdsOnPage = new Set((page.words ?? []).map((w) => w.id));
  const cellIdsOnPage = new Set<string>();
  for (const b of page.blocks ?? []) {
    if (b.type === 'table') {
      for (const r of (b as OcrTableBlock).rows ?? []) {
        for (const c of r.cells ?? []) {
          cellIdsOnPage.add(c.id);
        }
      }
    }
  }

  const maps: PageCorrectionMaps = {
    blockTargetIds: new Set<string>(),
    lineTargetIds: new Set<string>(),
    wordTargetIds: new Set<string>(),
    cellTargetIds: new Set<string>(),
    correctionIdsByTargetId: new Map<string, string[]>(),
    blockTextOverrides: new Map<string, string>(),
    lineTextOverrides: new Map<string, string>(),
    wordTextOverrides: new Map<string, string>(),
    cellTextOverrides: new Map<string, string>(),
  };

  const recordTarget = (
    targetType: OcrCorrectionTargetType | undefined,
    targetId: string,
    correctionId?: string,
    correctedText?: string,
  ) => {
    const inferredType: OcrCorrectionTargetType | undefined =
      targetType
      ?? (blockIdsOnPage.has(targetId)
        ? 'block'
        : lineIdsOnPage.has(targetId)
          ? 'line'
          : wordIdsOnPage.has(targetId)
            ? 'word'
            : cellIdsOnPage.has(targetId)
              ? 'tableCell'
              : undefined);

    if (inferredType === 'block') {
      maps.blockTargetIds.add(targetId);
      if (correctedText !== undefined) maps.blockTextOverrides.set(targetId, correctedText);
    } else if (inferredType === 'line') {
      maps.lineTargetIds.add(targetId);
      if (correctedText !== undefined) maps.lineTextOverrides.set(targetId, correctedText);
    } else if (inferredType === 'word') {
      maps.wordTargetIds.add(targetId);
      if (correctedText !== undefined) maps.wordTextOverrides.set(targetId, correctedText);
    } else if (inferredType === 'tableCell') {
      maps.cellTargetIds.add(targetId);
      if (correctedText !== undefined) maps.cellTextOverrides.set(targetId, correctedText);
    }

    if (correctionId) {
      const existing = maps.correctionIdsByTargetId.get(targetId) ?? [];
      if (!existing.includes(correctionId)) {
        existing.push(correctionId);
        maps.correctionIdsByTargetId.set(targetId, existing);
      }
    }
  };

  for (const diag of [...(page.diagnostics ?? []), ...(document.diagnostics ?? [])]) {
    if (diag.code !== 'CORRECTION_APPLIED' || !diag.targetId) continue;
    if (diag.pageIndex !== undefined && diag.pageIndex !== pageIndex) continue;
    recordTarget(diag.correctionTargetType, diag.targetId, diag.correctionId);
  }

  for (const corr of explicitCorrections) {
    if (corr.documentFingerprint !== document.documentFingerprint) continue;
    if (corr.pageIndex !== pageIndex) continue;
    recordTarget(corr.targetType, corr.targetId, corr.id, corr.correctedText);
  }

  return maps;
}

/**
 * Uniquely assigns each `OcrLine` on the page to at most one non-table block so
 * slightly overlapping Tesseract bounding boxes never duplicate lines across adjacent blocks.
 */
function assignPageLinesToBlocks(page: OcrPageResult): Map<string, OcrLine[]> {
  const result = new Map<string, OcrLine[]>();
  const nonTableBlocks = (page.blocks ?? []).filter((b) => b.type !== 'table');
  const tableWordIds = new Set((page.blocks ?? []).filter(({ type }) => type === 'table')
    .flatMap(({ wordIds }) => wordIds ?? []));
  const wordsById = new Map((page.words ?? []).map((word) => [word.id, word]));
  const lines = (page.lines ?? []).flatMap((line) => {
    if (!line.wordIds?.some((id) => tableWordIds.has(id))) return [line];
    const wordIds = line.wordIds.filter((id) => !tableWordIds.has(id));
    if (!wordIds.length) return [];
    const text = wordIds.map((id) => wordsById.get(id)?.text ?? '').filter(Boolean).join(' ');
    return [{ ...line, wordIds, text }];
  });
  if (nonTableBlocks.length === 0 || lines.length === 0) {
    return result;
  }

  const lineIdOwners = new Map<string, OcrAnyBlock[]>();
  for (const block of nonTableBlocks) {
    for (const lid of block.lineIds ?? []) {
      const list = lineIdOwners.get(lid) ?? [];
      list.push(block);
      lineIdOwners.set(lid, list);
    }
  }

  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

  for (const line of lines) {
    const declaredCandidates = lineIdOwners.get(line.id);
    const candidates =
      declaredCandidates && declaredCandidates.length > 0 ? declaredCandidates : nonTableBlocks;

    let bestBlock: OcrAnyBlock | null = null;
    let bestScore = -1;
    const lx1 = line.bbox.x;
    const ly1 = line.bbox.y;
    const lx2 = lx1 + line.bbox.width;
    const ly2 = ly1 + line.bbox.height;
    const lArea = Math.max(1e-6, line.bbox.width * line.bbox.height);
    const lt = norm(line.text ?? '');

    for (const block of candidates) {
      const rect = block.rect ?? block.bbox;
      if (!rect) continue;
      const bx1 = rect.x;
      const by1 = rect.y;
      const bx2 = bx1 + rect.width;
      const by2 = by1 + rect.height;
      const ox = Math.max(0, Math.min(lx2, bx2) - Math.max(lx1, bx1));
      const oy = Math.max(0, Math.min(ly2, by2) - Math.max(ly1, by1));
      const frac = (ox * oy) / lArea;
      const isDeclaredOnly = declaredCandidates?.length === 1;
      if (frac <= 0.1 && !isDeclaredOnly) continue;

      const bt = norm(block.text ?? '');
      const textHit = lt && bt.includes(lt) ? 2 : 0;
      const declaredBonus = declaredCandidates?.includes(block) ? 0.5 : 0;
      const score = textHit + declaredBonus + frac;
      if (score > bestScore) {
        bestScore = score;
        bestBlock = block;
      }
    }

    if (bestBlock) {
      const bucket = result.get(bestBlock.id) ?? [];
      bucket.push(line);
      result.set(bestBlock.id, bucket);
    }
  }

  return result;
}

function toDisplayRect(rect: PdfRect, viewportTransform?: OcrAffineTransform): PdfRect {
  return viewportTransform ? projectRectWithAffineTransform(rect, viewportTransform) : rect;
}

function resolveBlockEffectiveLines(input: {
  block: OcrAnyBlock;
  page: OcrPageResult;
  ownedLines: OcrLine[];
  wordMap: Map<string, OcrWord>;
  corrMaps: PageCorrectionMaps;
  explicitBlockOverride: boolean;
  viewportTransform?: OcrAffineTransform;
}): EffectiveLine[] {
  const { block, ownedLines, wordMap, corrMaps, explicitBlockOverride, viewportTransform } = input;
  const blockRect = block.rect ?? block.bbox ?? { x: 0, y: 0, width: 100, height: 14 };
  const blockDisplayRect = toDisplayRect(blockRect, viewportTransform);

  const syntheticLinesFromText = (rawText: string): EffectiveLine[] => {
    const parts = rawText
      .split(/\r?\n/)
      .map((part) => part.trim())
      .filter(Boolean);
    const total = Math.max(1, parts.length);
    const lineHeight = Math.max(8, blockDisplayRect.height / total);
    return parts.map((text, idx) => ({
      id: `synthetic-${block.id}-${idx}`,
      text,
      displayRect: {
        x: blockDisplayRect.x,
        y: blockDisplayRect.y + idx * lineHeight,
        width: blockDisplayRect.width,
        height: lineHeight,
      },
      rawRect: blockRect,
      wordIds: idx === 0 ? [...(block.wordIds ?? [])] : [],
      correctionIds: corrMaps.correctionIdsByTargetId.get(block.id) ?? [],
    }));
  };

  if (explicitBlockOverride) {
    const overrideText = corrMaps.blockTextOverrides.get(block.id) ?? block.text ?? '';
    return syntheticLinesFromText(overrideText);
  }

  if (ownedLines.length === 0) {
    return syntheticLinesFromText(block.text ?? '');
  }

  const orderedOwned = [...ownedLines]
    .map((line) => ({
      line,
      displayRect: toDisplayRect(line.bbox, viewportTransform),
    }))
    .sort((a, b) => a.displayRect.y - b.displayRect.y || a.displayRect.x - b.displayRect.x);

  const reconstructed: EffectiveLine[] = orderedOwned.map(({ line, displayRect }) => {
    const explicitLineText = corrMaps.lineTextOverrides.get(line.id);
    const hasLineCorrection = corrMaps.lineTargetIds.has(line.id);
    let lineText = explicitLineText ?? line.text ?? '';

    const lineWords = (line.wordIds ?? [])
      .map((wid) => wordMap.get(wid))
      .filter((w): w is OcrWord => Boolean(w));

    const hasChildWordCorrection = lineWords.some((w) => corrMaps.wordTargetIds.has(w.id));
    if (!hasLineCorrection && hasChildWordCorrection && lineWords.length > 0) {
      const sortedWords = [...lineWords].sort((a, b) => {
        const da = toDisplayRect(a.bbox, viewportTransform);
        const db = toDisplayRect(b.bbox, viewportTransform);
        return da.x - db.x;
      });
      lineText = sortedWords
        .map((w) => corrMaps.wordTextOverrides.get(w.id) ?? w.text)
        .filter(Boolean)
        .join(' ')
        .trim();
    }

    const corrIds = [
      ...(corrMaps.correctionIdsByTargetId.get(line.id) ?? []),
      ...lineWords.flatMap((w) => corrMaps.correctionIdsByTargetId.get(w.id) ?? []),
    ];

    return {
      id: line.id,
      text: lineText.trim(),
      displayRect,
      rawRect: line.bbox,
      wordIds: [...(line.wordIds ?? [])],
      correctionIds: corrIds,
    };
  });

  // Guard against ever dropping text present in `block.text` when lines are incomplete/fragmented
  const anyLineOrWordCorrectionInBlock =
    reconstructed.some((l) => corrMaps.lineTargetIds.has(l.id) || l.correctionIds.length > 0)
    || (block.wordIds ?? []).some((wid) => corrMaps.wordTargetIds.has(wid));

  const nonEmptyLines = reconstructed.filter((l) => l.text.length > 0);
  if (!anyLineOrWordCorrectionInBlock && block.text?.trim()) {
    const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
    const blockTokens = norm(block.text).split(' ').filter(Boolean);
    const linesJoined = norm(nonEmptyLines.map((l) => l.text).join(' '));
    const hasMissingBlockToken = blockTokens.some((tok) => !linesJoined.includes(tok));
    if (hasMissingBlockToken) {
      return syntheticLinesFromText(block.text);
    }
  }

  return nonEmptyLines.length > 0 ? nonEmptyLines : syntheticLinesFromText(block.text ?? '');
}

function collectCorrectionIdsForBlock(
  block: OcrAnyBlock,
  lines: EffectiveLine[],
  wordIds: string[],
  corrMaps: PageCorrectionMaps,
  explicitBlockOverride: boolean,
): string[] {
  const seen = new Set<string>();
  for (const cid of corrMaps.correctionIdsByTargetId.get(block.id) ?? []) {
    seen.add(cid);
  }
  if (!explicitBlockOverride) {
    for (const l of lines) {
      for (const cid of l.correctionIds) seen.add(cid);
    }
    for (const wid of wordIds) {
      for (const cid of corrMaps.correctionIdsByTargetId.get(wid) ?? []) seen.add(cid);
    }
  }
  return Array.from(seen);
}

function projectTableBlock(input: {
  block: OcrTableBlock;
  page: OcrPageResult;
  pageIndex: number;
  pageNumber: number;
  includeTables: boolean;
  includeReviewMarkers: boolean;
  corrMaps: PageCorrectionMaps;
  viewportTransform?: OcrAffineTransform;
}): ProjectedMarkdownBlock[] {
  const { block, page, pageIndex, pageNumber, corrMaps } = input;
  const blockCorrIds = new Set<string>(corrMaps.correctionIdsByTargetId.get(block.id) ?? []);

  // Explicit block correction on a table overrides table matrix cleanly
  if (corrMaps.blockTargetIds.has(block.id)) {
    const rawOverride = (corrMaps.blockTextOverrides.get(block.id) ?? block.text ?? '').trim();
    if (!rawOverride) return [];
    return [
      {
        id: block.id,
        kind: 'paragraph',
        markdown: rawOverride
          .split(/\r?\n\r?\n/)
          .map((p) => escapeMarkdownParagraphText(p.trim()))
          .filter(Boolean)
          .join('\n\n'),
        rawText: rawOverride,
        pageIndex,
        pageNumber,
        pageId: block.pageId ?? page.pageId,
        bbox: block.rect ?? block.bbox,
        sourceBlockIds: [block.id],
        sourceLineIds: [],
        sourceWordIds: [],
        correctionIds: Array.from(blockCorrIds),
      },
    ];
  }

  if (block.source === OCR_RULED_TABLE_REVIEW_SOURCE) {
    if (!input.includeReviewMarkers) return [];
    const bbox = block.bbox ?? block.rect;
    const pageId = block.pageId ?? page.pageId;
    const correctionIds = [...blockCorrIds];
    const sourceBlockIds = [block.id];
    return [{
      id: block.id,
      kind: 'complex-table-review',
      markdown: '> [Complex table crop review needed (Page ' + pageNumber + ', id: ' + block.id + ')]',
      rawText: '',
      pageIndex, pageNumber, pageId, bbox, sourceBlockIds, correctionIds,
      sourceLineIds: [], sourceWordIds: [],
      cropCandidate: {
        id: 'crop-' + pageIndex + '-' + block.id,
        kind: 'complex-table',
        pageIndex, pageNumber, pageId, bbox, sourceBlockIds, correctionIds,
        sourceLineIds: [], sourceText: '',
        reason: 'The visible table contains math and needs a source-crop review.',
      },
    }];
  }

  const correctedTable: OcrTableBlock = {
    ...block,
    rows: (block.rows ?? []).map((row) => ({
      ...row,
      cells: (row.cells ?? []).map((cell) => {
        for (const cid of corrMaps.correctionIdsByTargetId.get(cell.id) ?? []) {
          blockCorrIds.add(cid);
        }
        const override = corrMaps.cellTextOverrides.get(cell.id);
        return override !== undefined ? { ...cell, text: override } : cell;
      }),
    })),
  };

  const validation = validateRectangularOcrTable(correctedTable);

  if (validation.valid && input.includeTables) {
    const md = formatTableBlockToMarkdown(correctedTable).trim();
    const rawText = correctedTable.rows
      .map((r) => r.cells.map((c) => c.text).filter(Boolean).join(' '))
      .filter(Boolean)
      .join('\n');
    if (!md) return [];
    return [
      {
        id: block.id,
        kind: 'table',
        markdown: md,
        rawText,
        pageIndex,
        pageNumber,
        pageId: block.pageId ?? page.pageId,
        bbox: block.rect ?? block.bbox,
        sourceBlockIds: [block.id],
        sourceLineIds: [],
        sourceWordIds: [],
        correctionIds: Array.from(blockCorrIds),
        tableData: correctedTable,
      },
    ];
  }

  // Rejected speculative / 1-row / mixed-content / disabled table:
  // Preserve underlying source lines strictly in reading order.
  const preservedLines = extractTableSourceLines(correctedTable, input.viewportTransform);
  const rawText = preservedLines.map((l) => l.text).join('\n');
  if (!rawText) return [];

  if (validation.isOneRowOrMixedContent && input.includeReviewMarkers) {
    const rect = block.rect ?? block.bbox ?? { x: 0, y: 0, width: 0, height: 0 };
    const cropCandidate: ProjectedMarkdownCropCandidate = {
      id: `crop-${pageIndex}-${block.id}`,
      kind: 'complex-table',
      pageIndex,
      pageNumber,
      pageId: block.pageId ?? page.pageId,
      bbox: rect,
      sourceBlockIds: [block.id],
      sourceLineIds: [],
      correctionIds: Array.from(blockCorrIds),
      reason: `Rejected non-rectangular table (${validation.reason ?? 'mixed-content'}); eligible for source-crop export.`,
      sourceText: rawText,
    };
    const bodyLines = preservedLines
      .map((l) => escapeMarkdownParagraphText(l.text))
      .filter(Boolean)
      .join('\n\n');
    const marker = `> [Complex table crop review needed (Page ${pageNumber}, id: ${block.id})]`;
    return [
      {
        id: block.id,
        kind: 'complex-table-review',
        markdown: `${bodyLines}\n\n${marker}`,
        rawText,
        pageIndex,
        pageNumber,
        pageId: block.pageId ?? page.pageId,
        bbox: rect,
        sourceBlockIds: [block.id],
        sourceLineIds: [],
        sourceWordIds: [],
        correctionIds: Array.from(blockCorrIds),
        cropCandidate,
      },
    ];
  }

  // False speculative table formed from continuous prose: restore as clean readable prose!
  const proseParagraph = preservedLines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
  return [
    {
      id: block.id,
      kind: 'paragraph',
      markdown: escapeMarkdownParagraphText(proseParagraph),
      rawText: proseParagraph,
      pageIndex,
      pageNumber,
      pageId: block.pageId ?? page.pageId,
      bbox: block.rect ?? block.bbox,
      sourceBlockIds: [block.id],
      sourceLineIds: [],
      sourceWordIds: [],
      correctionIds: Array.from(blockCorrIds),
    },
  ];
}

function extractTableSourceLines(
  table: OcrTableBlock,
  viewportTransform?: OcrAffineTransform,
): Array<{ text: string; displayY: number }> {
  const rows = table.rows ?? [];
  const lineEntries: Array<{ text: string; displayY: number }> = [];

  for (const row of rows) {
    const cells = [...(row.cells ?? [])].sort((a, b) => {
      const da = toDisplayRect(a.bbox, viewportTransform);
      const db = toDisplayRect(b.bbox, viewportTransform);
      return da.x - db.x;
    });
    const text = cells.map((c) => (c.text ?? '').trim()).filter(Boolean).join(' ').trim();
    if (!text) continue;
    const minY = cells.length > 0
      ? Math.min(...cells.map((c) => toDisplayRect(c.bbox, viewportTransform).y))
      : 0;
    lineEntries.push({ text, displayY: minY });
  }

  if (lineEntries.length === 0 && table.text?.trim()) {
    return table.text
      .split(/\r?\n/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((text, idx) => ({ text, displayY: idx * 14 }));
  }

  return lineEntries;
}

function projectExplicitListBlock(lines: EffectiveLine[]): {
  markdown: string;
  rawText: string;
} {
  if (lines.length === 0) {
    return { markdown: '', rawText: '' };
  }

  const items: Array<{ marker: string; parts: string[] }> = [];

  for (const line of lines) {
    const parsed = parseListMarker(line.text);
    if (parsed) {
      items.push({ marker: parsed.normalizedMarker, parts: [parsed.body] });
    } else if (items.length > 0) {
      items[items.length - 1]!.parts.push(line.text);
    } else {
      items.push({ marker: '-', parts: [line.text] });
    }
  }

  const formattedItems = items.map((item) => {
    const joined = item.parts.join(' ').replace(/\s+/g, ' ').trim();
    return `${item.marker} ${escapeInlineMarkdownText(joined)}`;
  });

  return {
    markdown: formattedItems.join('\n'),
    rawText: lines.map((l) => l.text).join('\n'),
  };
}

function projectExplicitEquationBlock(input: {
  block: OcrBlock;
  effectiveLines: EffectiveLine[];
  pageIndex: number;
  pageNumber: number;
  pageId?: PageId;
  sourceLineIds: string[];
  sourceWordIds: string[];
  correctionIds: string[];
  includeReviewMarkers: boolean;
  regions: OcrRegion[];
}): ProjectedMarkdownBlock | null {
  const { block, effectiveLines, pageIndex, pageNumber } = input;
  const rawEqText = effectiveLines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
  const rect = block.rect ?? block.bbox ?? { x: 0, y: 0, width: 0, height: 0 };

  const latexCandidate = block.latex?.trim() ?? '';
  const hasExplicitConfirmation =
    Boolean(latexCandidate)
    && block.latexVerified !== false
    && block.verificationStatus !== 'unverified'
    && block.verificationStatus !== 'draft'
    // Explicit correction overlays must never republish stale verified math.
    && !(input.correctionIds.length>0&&rawEqText&&rawEqText!==latexCandidate);

  if (hasExplicitConfirmation) {
    return {
      id: block.id,
      kind: 'equation-confirmed',
      markdown: `$$\n${latexCandidate}\n$$`,
      rawText: rawEqText || latexCandidate,
      pageIndex,
      pageNumber,
      pageId: input.pageId,
      bbox: rect,
      sourceBlockIds: [block.id],
      sourceLineIds: input.sourceLineIds,
      sourceWordIds: input.sourceWordIds,
      correctionIds: input.correctionIds,
    };
  }

  const displayRaw = rawEqText || latexCandidate;
  if (!displayRaw && !input.includeReviewMarkers) {
    return null;
  }

  const cropCandidate: ProjectedMarkdownCropCandidate = {
    id: `crop-${pageIndex}-${block.id}`,
    kind: 'equation',
    pageIndex,
    pageNumber,
    pageId: input.pageId,
    bbox: rect,
    sourceBlockIds: [block.id],
    sourceLineIds: input.sourceLineIds,
    correctionIds: input.correctionIds,
    reason: 'Unverified equation block; raw OCR math kept out of LaTeX delimiters.',
    sourceText: displayRaw,
  };

  const escapedRaw = displayRaw ? escapeInlineMarkdownText(displayRaw) : 'see source scan';
  return {
    id: block.id,
    kind: 'equation-review',
    markdown: input.includeReviewMarkers
      ? `> [Equation review needed (Page ${pageNumber}, id: ${block.id}): ${escapedRaw}]`
      : escapeMarkdownParagraphText(displayRaw),
    rawText: displayRaw,
    pageIndex,
    pageNumber,
    pageId: input.pageId,
    bbox: rect,
    sourceBlockIds: [block.id],
    sourceLineIds: input.sourceLineIds,
    sourceWordIds: input.sourceWordIds,
    correctionIds: input.correctionIds,
    cropCandidate,
  };
}

function projectUntypedBlock(input: {
  block: OcrAnyBlock;
  effectiveLines: EffectiveLine[];
  pageIndex: number;
  pageNumber: number;
  pageId?: PageId;
  sourceWordIds: string[];
  correctionIds: string[];
  includeReviewMarkers: boolean;
  allowVerticalGapSplit: boolean;
  explicitBlockOverride: boolean;
}): ProjectedMarkdownBlock[] {
  const { block, effectiveLines, pageIndex, pageNumber } = input;
  if (effectiveLines.length === 0) return [];

  const rect = block.rect ?? block.bbox ?? { x: 0, y: 0, width: 0, height: 0 };

  // When an explicit block correction contains blank-line breaks (\n\n), preserve its paragraph structure cleanly
  if (input.explicitBlockOverride) {
    const rawOverride = block.text ?? effectiveLines.map((l) => l.text).join('\n');
    const segments = rawOverride.split(/\r?\n\s*\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (segments.length > 1) {
      return segments.map((seg, idx) => ({
        id: `${block.id}-seg-${idx + 1}`,
        kind: 'paragraph',
        markdown: escapeMarkdownParagraphText(seg),
        rawText: seg,
        pageIndex,
        pageNumber,
        pageId: input.pageId,
        bbox: rect,
        sourceBlockIds: [block.id],
        sourceLineIds: [],
        sourceWordIds: idx === 0 ? input.sourceWordIds : [],
        correctionIds: input.correctionIds,
      }));
    }
  }

  const out: ProjectedMarkdownBlock[] = [];
  let cursor = 0;
  let segIndex = 0;

  // 1. Leading caption or heading split when OCR grouped a title/caption with body prose
  if (effectiveLines.length > 1) {
    const first = effectiveLines[0]!;
    const second = effectiveLines[1]!;
    if (isCaptionCandidateText(first.text, 1) && !isCaptionCandidateText(second.text, 1)) {
      const gap = second.displayRect.y - (first.displayRect.y + first.displayRect.height);
      const firstEndsSentence = /[.?!]$/.test(first.text.trim());
      if (firstEndsSentence || (input.allowVerticalGapSplit && gap > first.displayRect.height * 0.6)) {
        out.push(
          buildProjectedBlock({
            id: `${block.id}-seg-${++segIndex}`,
            kind: 'caption',
            lines: [first],
            markdown: `*${escapeInlineMarkdownText(first.text)}*`,
            block,
            pageIndex,
            pageNumber,
            pageId: input.pageId,
            sourceWordIds: [],
            correctionIds: input.correctionIds,
          }),
        );
        cursor = 1;
      }
    } else if (
      isStrongHeadingCandidateLine(first.text)
      && isClearBodyContinuationLine(first, second, effectiveLines.slice(1))
    ) {
      out.push(
        buildProjectedBlock({
          id: `${block.id}-seg-${++segIndex}`,
          kind: 'heading',
          level: 3,
          lines: [first],
          markdown: `### ${escapeInlineMarkdownText(first.text)}`,
          block,
          pageIndex,
          pageNumber,
          pageId: input.pageId,
          sourceWordIds: [],
          correctionIds: input.correctionIds,
        }),
      );
      cursor = 1;
    }
  }

  const remaining = effectiveLines.slice(cursor);
  if (remaining.length === 0) return out;

  // 2. Check whole remaining segment as caption candidate
  const combinedRemaining = remaining.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
  if (isCaptionCandidateText(remaining[0]!.text, remaining.length, combinedRemaining)) {
    out.push(
      buildProjectedBlock({
        id: segIndex === 0 ? block.id : `${block.id}-seg-${++segIndex}`,
        kind: 'caption',
        lines: remaining,
        markdown: `*${escapeInlineMarkdownText(combinedRemaining)}*`,
        block,
        pageIndex,
        pageNumber,
        pageId: input.pageId,
        sourceWordIds: segIndex === 0 ? input.sourceWordIds : [],
        correctionIds: input.correctionIds,
      }),
    );
    return out;
  }

  // 3. Check whole remaining segment as heading candidate (1-2 short isolated lines)
  if (isHeadingCandidateSegment(remaining)) {
    out.push(
      buildProjectedBlock({
        id: segIndex === 0 ? block.id : `${block.id}-seg-${++segIndex}`,
        kind: 'heading',
        level: 3,
        lines: remaining,
        markdown: `### ${escapeInlineMarkdownText(combinedRemaining)}`,
        block,
        pageIndex,
        pageNumber,
        pageId: input.pageId,
        sourceWordIds: segIndex === 0 ? input.sourceWordIds : [],
        correctionIds: input.correctionIds,
      }),
    );
    return out;
  }

  // 4. Check repeated list markers at shared indent inside remaining lines
  const listExtraction = tryExtractListAndPrefixFromLines(remaining);
  if (listExtraction) {
    if (listExtraction.prefixLines.length > 0) {
      out.push(
        ...splitAndEmitProseParagraphs({
          lines: listExtraction.prefixLines,
          block,
          pageIndex,
          pageNumber,
          pageId: input.pageId,
          idBase: block.id,
          startSegIndex: segIndex,
          sourceWordIds: segIndex === 0 ? input.sourceWordIds : [],
          correctionIds: input.correctionIds,
          allowVerticalGapSplit: input.allowVerticalGapSplit,
        }),
      );
      segIndex += out.length;
    }
    const listFormatted = listExtraction.items
      .map((item) => {
        const body = item.parts.join(' ').replace(/\s+/g, ' ').trim();
        return `${item.marker} ${escapeInlineMarkdownText(body)}`;
      })
      .join('\n');
    const allListLines = listExtraction.items.flatMap((it) => it.lines);
    out.push(
      buildProjectedBlock({
        id: `${block.id}-list-${++segIndex}`,
        kind: 'list',
        lines: allListLines,
        markdown: listFormatted,
        block,
        pageIndex,
        pageNumber,
        pageId: input.pageId,
        sourceWordIds: [],
        correctionIds: input.correctionIds,
      }),
    );
    return out;
  }

  // 5. Check conservative unverified isolated equation block
  if (isConservativeUntypedEquationCandidate(remaining, combinedRemaining)) {
    const cropCandidate: ProjectedMarkdownCropCandidate = {
      id: `crop-${pageIndex}-${block.id}`,
      kind: 'equation',
      pageIndex,
      pageNumber,
      pageId: input.pageId,
      bbox: rect,
      sourceBlockIds: [block.id],
      sourceLineIds: remaining.map((l) => l.id).filter((id) => !id.startsWith('synthetic-')),
      correctionIds: input.correctionIds,
      reason: 'Isolated untyped equation candidate kept out of LaTeX delimiters.',
      sourceText: combinedRemaining,
    };
    const escapedEq = escapeInlineMarkdownText(combinedRemaining);
    out.push(
      buildProjectedBlock({
        id: segIndex === 0 ? block.id : `${block.id}-seg-${++segIndex}`,
        kind: 'equation-review',
        lines: remaining,
        markdown: input.includeReviewMarkers
          ? `> [Equation review needed (Page ${pageNumber}, id: ${block.id}): ${escapedEq}]`
          : escapeMarkdownParagraphText(combinedRemaining),
        block,
        pageIndex,
        pageNumber,
        pageId: input.pageId,
        sourceWordIds: segIndex === 0 ? input.sourceWordIds : [],
        correctionIds: input.correctionIds,
        cropCandidate,
      }),
    );
    return out;
  }

  // 6. Standard prose paragraphs with wrap folding
  out.push(
    ...splitAndEmitProseParagraphs({
      lines: remaining,
      block,
      pageIndex,
      pageNumber,
      pageId: input.pageId,
      idBase: block.id,
      startSegIndex: segIndex,
      sourceWordIds: segIndex === 0 ? input.sourceWordIds : [],
      correctionIds: input.correctionIds,
      allowVerticalGapSplit: input.allowVerticalGapSplit,
    }),
  );
  return out;
}

function buildProjectedBlock(input: {
  id: string;
  kind: ProjectedMarkdownBlockKind;
  level?: number;
  lines: EffectiveLine[];
  markdown: string;
  block: OcrAnyBlock;
  pageIndex: number;
  pageNumber: number;
  pageId?: PageId;
  sourceWordIds: string[];
  correctionIds: string[];
  cropCandidate?: ProjectedMarkdownCropCandidate;
}): ProjectedMarkdownBlock {
  return {
    id: input.id,
    kind: input.kind,
    ...(input.level ? { level: input.level } : {}),
    markdown: input.markdown,
    rawText: input.lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim(),
    pageIndex: input.pageIndex,
    pageNumber: input.pageNumber,
    pageId: input.block.pageId ?? input.pageId,
    bbox: input.block.rect ?? input.block.bbox,
    sourceBlockIds: [input.block.id],
    sourceLineIds: input.lines.map((l) => l.id).filter((id) => !id.startsWith('synthetic-')),
    sourceWordIds: input.sourceWordIds,
    correctionIds: input.correctionIds,
    ...(input.cropCandidate ? { cropCandidate: input.cropCandidate } : {}),
  };
}

function splitAndEmitProseParagraphs(input: {
  lines: EffectiveLine[];
  block: OcrAnyBlock;
  pageIndex: number;
  pageNumber: number;
  pageId?: PageId;
  idBase: string;
  startSegIndex: number;
  sourceWordIds: string[];
  correctionIds: string[];
  allowVerticalGapSplit: boolean;
}): ProjectedMarkdownBlock[] {
  const { lines } = input;
  if (lines.length === 0) return [];

  const maxLineWidth = Math.max(...lines.map((l) => l.displayRect.width), 1);
  const minLeftX = Math.min(...lines.map((l) => l.displayRect.x));
  const heights = lines.map((l) => l.displayRect.height).sort((a, b) => a - b);
  const medianLineHeight = heights[Math.floor(heights.length / 2)] ?? 12;

  const groups: EffectiveLine[][] = [[lines[0]!]];
  for (let i = 1; i < lines.length; i += 1) {
    const prev = lines[i - 1]!;
    const curr = lines[i]!;
    const gap = curr.displayRect.y - (prev.displayRect.y + prev.displayRect.height);

    const hasLargeGap =
      input.allowVerticalGapSplit
      && gap > Math.max(8, medianLineHeight * 0.9);
    const hasIndentBreak =
      /[.?!:]$/.test(prev.text.trim())
      && prev.displayRect.width < maxLineWidth * 0.78
      && curr.displayRect.x - minLeftX >= 8;

    if (hasLargeGap || hasIndentBreak) {
      groups.push([curr]);
    } else {
      groups[groups.length - 1]!.push(curr);
    }
  }

  return groups.map((group, idx) => {
    const text = group.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
    const id = input.startSegIndex === 0 && idx === 0 && groups.length === 1
      ? input.idBase
      : `${input.idBase}-p-${input.startSegIndex + idx + 1}`;
    return buildProjectedBlock({
      id,
      kind: 'paragraph',
      lines: group,
      markdown: escapeMarkdownParagraphText(text),
      block: input.block,
      pageIndex: input.pageIndex,
      pageNumber: input.pageNumber,
      pageId: input.pageId,
      sourceWordIds: idx === 0 ? input.sourceWordIds : [],
      correctionIds: input.correctionIds,
    });
  });
}

function consolidatePageBlocks(input: {
  blocks: ProjectedMarkdownBlock[];
  page: OcrPageResult;
  pageIndex: number;
  pageNumber: number;
  viewportTransform?: OcrAffineTransform;
  includeReviewMarkers: boolean;
  canUseVerticalDisplayGap: boolean;
}): ProjectedMarkdownBlock[] {
  const { blocks, viewportTransform } = input;
  if (blocks.length === 0) return [];

  // Pass 1: Merge closely stacked split headings cleanly into one heading
  const afterHeadingMerge: ProjectedMarkdownBlock[] = [];
  for (const blk of blocks) {
    const prev = afterHeadingMerge[afterHeadingMerge.length - 1];
    if (
      prev
      && prev.kind === 'heading'
      && blk.kind === 'heading'
      && shouldMergeSplitHeadings(prev, blk, viewportTransform, input.canUseVerticalDisplayGap)
    ) {
      const mergedRaw = `${prev.rawText} ${blk.rawText}`.replace(/\s+/g, ' ').trim();
      afterHeadingMerge[afterHeadingMerge.length - 1] = {
        ...prev,
        rawText: mergedRaw,
        markdown: `### ${escapeInlineMarkdownText(mergedRaw)}`,
        bbox: unionPdfRects(prev.bbox, blk.bbox),
        sourceBlockIds: dedupeStrings([...prev.sourceBlockIds, ...blk.sourceBlockIds]),
        sourceLineIds: dedupeStrings([...prev.sourceLineIds, ...blk.sourceLineIds]),
        sourceWordIds: dedupeStrings([...prev.sourceWordIds, ...blk.sourceWordIds]),
        correctionIds: dedupeStrings([...prev.correctionIds, ...blk.correctionIds]),
      };
      continue;
    }
    afterHeadingMerge.push(blk);
  }

  // Pass 2: Promote consecutive single/few-line list-marked paragraph blocks at shared indent to a list
  const afterListConsolidation: ProjectedMarkdownBlock[] = [];
  let idx = 0;
  while (idx < afterHeadingMerge.length) {
    const startBlk = afterHeadingMerge[idx]!;
    const startMarker = startBlk.kind === 'paragraph' ? parseListMarker(startBlk.rawText) : null;
    if (!startMarker || !startBlk.bbox) {
      afterListConsolidation.push(startBlk);
      idx += 1;
      continue;
    }

    const startDisplayX = toDisplayRect(startBlk.bbox, viewportTransform).x;
    const run: Array<{ blk: ProjectedMarkdownBlock; parsed: ParsedListMarker }> = [
      { blk: startBlk, parsed: startMarker },
    ];

    let j = idx + 1;
    while (j < afterHeadingMerge.length) {
      const nextBlk = afterHeadingMerge[j]!;
      if (nextBlk.kind !== 'paragraph' || !nextBlk.bbox) break;
      const nextParsed = parseListMarker(nextBlk.rawText);
      if (!nextParsed || nextParsed.family !== startMarker.family) break;
      const nextDisplayX = toDisplayRect(nextBlk.bbox, viewportTransform).x;
      if (Math.abs(nextDisplayX - startDisplayX) > 16) break;
      run.push({ blk: nextBlk, parsed: nextParsed });
      j += 1;
    }

    if (run.length >= 2) {
      const mdLines = run.map(
        ({ parsed }) => `${parsed.normalizedMarker} ${escapeInlineMarkdownText(parsed.body)}`,
      );
      const mergedRect = run.reduce<PdfRect | undefined>(
        (acc, item) => unionPdfRects(acc, item.blk.bbox),
        undefined,
      );
      afterListConsolidation.push({
        id: `list-${input.pageIndex}-${run[0]!.blk.id}`,
        kind: 'list',
        markdown: mdLines.join('\n'),
        rawText: run.map((r) => r.blk.rawText).join('\n'),
        pageIndex: input.pageIndex,
        pageNumber: input.pageNumber,
        pageId: startBlk.pageId,
        bbox: mergedRect,
        sourceBlockIds: dedupeStrings(run.flatMap((r) => r.blk.sourceBlockIds)),
        sourceLineIds: dedupeStrings(run.flatMap((r) => r.blk.sourceLineIds)),
        sourceWordIds: dedupeStrings(run.flatMap((r) => r.blk.sourceWordIds)),
        correctionIds: dedupeStrings(run.flatMap((r) => r.blk.correctionIds)),
      });
      idx = j;
      continue;
    }

    afterListConsolidation.push(startBlk);
    idx += 1;
  }

  // Pass 3: Identify mixed-content / multi-column horizontal diagram+table bands (e.g. Kepler row)
  // that have separate short column fragments at overlapping display Y + math/tabular tokens,
  // without altering prose flow or duplicating source text.
  if (input.includeReviewMarkers && afterListConsolidation.length >= 2) {
    return annotateMixedContentBands({
      blocks: afterListConsolidation,
      page: input.page,
      pageIndex: input.pageIndex,
      pageNumber: input.pageNumber,
      viewportTransform,
    });
  }

  return afterListConsolidation;
}

function annotateMixedContentBands(input: {
  blocks: ProjectedMarkdownBlock[];
  page: OcrPageResult;
  pageIndex: number;
  pageNumber: number;
  viewportTransform?: OcrAffineTransform;
}): ProjectedMarkdownBlock[] {
  const { blocks, viewportTransform, pageIndex, pageNumber } = input;
  const isSparseOrDiagramPage = blocks.length <= 12;
  if (!isSparseOrDiagramPage) {
    return blocks;
  }

  // Do not trigger if this page already has a complex-table-review block
  if (blocks.some((b) => b.kind === 'complex-table-review')) {
    return blocks;
  }

  const candidateIndices: number[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i]!;
    if (
      b.kind === 'coverage-marker'
      || b.kind === 'table'
      || b.kind === 'heading'
      || b.kind === 'list'
    ) {
      continue;
    }
    if (!b.bbox) continue;
    const wordsCount = b.rawText.split(/\s+/).filter(Boolean).length;
    if (wordsCount > 14 && b.kind === 'paragraph') continue;
    candidateIndices.push(i);
  }

  if (candidateIndices.length < 3) {
    return blocks;
  }

  // Check if at least two distinct X columns coexist at overlapping display Y AND include math/equation review
  const hasEquationMarker = candidateIndices.some(
    (idx) => blocks[idx]!.kind === 'equation-review' || MATH_OPERATOR_RE.test(blocks[idx]!.rawText),
  );
  if (!hasEquationMarker) {
    return blocks;
  }

  const rects = candidateIndices.map((idx) => toDisplayRect(blocks[idx]!.bbox!, viewportTransform));
  const distinctColumns = new Set(rects.map((r) => Math.round(r.x / 30)));
  if (distinctColumns.size < 2) {
    return blocks;
  }

  const hasOverlappingRows = rects.some((a, ai) =>
    rects.some(
      (b, bi) =>
        ai !== bi
        && Math.abs(a.x - b.x) >= 12
        && Math.abs(a.y - b.y) <= 24,
    ),
  );
  if (!hasOverlappingRows) {
    return blocks;
  }

  const bandBlocks = candidateIndices.map((idx) => blocks[idx]!);
  const unionRect = bandBlocks.reduce<PdfRect | undefined>(
    (acc, b) => unionPdfRects(acc, b.bbox),
    undefined,
  );
  if (!unionRect) return blocks;

  const sourceBlockIds = dedupeStrings(bandBlocks.flatMap((b) => b.sourceBlockIds));
  const cropCandidate: ProjectedMarkdownCropCandidate = {
    id: `crop-${pageIndex}-mixed-band`,
    kind: 'complex-table',
    pageIndex,
    pageNumber,
    pageId: input.page.pageId,
    bbox: unionRect,
    sourceBlockIds,
    sourceLineIds: dedupeStrings(bandBlocks.flatMap((b) => b.sourceLineIds)),
    correctionIds: dedupeStrings(bandBlocks.flatMap((b) => b.correctionIds)),
    reason: 'Mixed-content multi-column table / diagram region eligible for Phase 5 source crop.',
    sourceText: bandBlocks.map((b) => b.rawText).filter(Boolean).join(' '),
  };

  const insertAfter = candidateIndices[candidateIndices.length - 1]!;
  const markerBlock: ProjectedMarkdownBlock = {
    id: `complex-table-review-${pageIndex}`,
    kind: 'complex-table-review',
    markdown: `> [Complex table crop review needed (Page ${pageNumber}, blocks: ${sourceBlockIds.join(', ')})]`,
    rawText: '',
    pageIndex,
    pageNumber,
    pageId: input.page.pageId,
    bbox: unionRect,
    sourceBlockIds,
    sourceLineIds: cropCandidate.sourceLineIds,
    sourceWordIds: [],
    correctionIds: cropCandidate.correctionIds,
    cropCandidate,
  };

  return [
    ...blocks.slice(0, insertAfter + 1),
    markerBlock,
    ...blocks.slice(insertAfter + 1),
  ];
}

function shouldMergeSplitHeadings(
  prev: ProjectedMarkdownBlock,
  next: ProjectedMarkdownBlock,
  viewportTransform: OcrAffineTransform | undefined,
  canUseVerticalDisplayGap: boolean,
): boolean {
  const prevWords = prev.rawText.split(/\s+/).filter(Boolean);
  const nextWords = next.rawText.split(/\s+/).filter(Boolean);
  if (prevWords.length + nextWords.length > 12) return false;
  if (/[.?!:;]$/.test(prev.rawText)) return false;

  // Never merge when next block begins a new numbered section (e.g. 11.1, 11.2, Chapter N)
  if (/^(?:\d+(?:\.\d+)*|chapter\s+\d+|section\s+\d+)\b/i.test(next.rawText)) {
    return false;
  }

  if (!prev.bbox || !next.bbox || !canUseVerticalDisplayGap) {
    return false;
  }

  const pRect = toDisplayRect(prev.bbox, viewportTransform);
  const nRect = toDisplayRect(next.bbox, viewportTransform);
  const gap = nRect.y - (pRect.y + pRect.height);
  const maxHeight = Math.max(pRect.height, nRect.height, 12);

  if (gap < -4 || gap > maxHeight * 1.25) {
    return false;
  }

  // Only merge if prev is a bare chapter/section token (e.g. "CHAPTER 11") or both share style/casing cleanly
  const prevIsBarePrefix = /^(?:chapter|section|part|unit)?\s*\d+(?:\.\d+)*\.?$/i.test(prev.rawText.trim());
  const bothUpper = isMostlyUppercaseHeadingText(prev.rawText) && isMostlyUppercaseHeadingText(next.rawText);
  return prevIsBarePrefix || bothUpper;
}

function isCaptionCandidateText(
  firstLineText: string,
  lineCount: number,
  combinedText = firstLineText,
): boolean {
  if (!CAPTION_LINE_RE.test(firstLineText.trim())) {
    return false;
  }
  const wordCount = combinedText.split(/\s+/).filter(Boolean).length;
  return lineCount <= 4 && wordCount <= 45;
}

function isStrongHeadingCandidateLine(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 85) return false;
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 10) return false;
  if (/[,;]$/.test(trimmed) || MATH_OPERATOR_RE.test(trimmed)) return false;
  if (CAPTION_LINE_RE.test(trimmed)) return false;

  return (
    SECTION_HEADING_PREFIX_RE.test(trimmed)
    || isMostlyUppercaseHeadingText(trimmed)
  );
}

function isClearBodyContinuationLine(
  _headingLine: EffectiveLine,
  secondLine: EffectiveLine,
  remainingLines: EffectiveLine[],
): boolean {
  const s = secondLine.text.trim();
  if (!s) return false;
  const combinedWords = remainingLines.map((l) => l.text).join(' ').split(/\s+/).filter(Boolean);
  return (
    remainingLines.length >= 2
    || combinedWords.length > 12
    || (/^[A-Z]?[a-z]{2,}/.test(s) && !isMostlyUppercaseHeadingText(s) && combinedWords.length >= 8)
  );
}

function isHeadingCandidateSegment(lines: EffectiveLine[]): boolean {
  if (lines.length === 0 || lines.length > 2) return false;
  const text = lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 90) return false;
  if (/[,;]$/.test(text) || /[.?!]$/.test(text) || MATH_OPERATOR_RE.test(text)) return false;
  if (CAPTION_LINE_RE.test(text)) return false;

  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 12) return false;
  if (!/[A-Za-z]{3,}/.test(text)) return false;

  // Reject single-level list-item markers ("1. Find..." or "(a) option") unless multi-level section ("11.1 ...")
  if (/^(?:\(\d+\)|\([a-zA-Z]\)|[•◦▪\-*])\s+/.test(text)) return false;

  if (SECTION_HEADING_PREFIX_RE.test(text)) {
    return true;
  }

  return isMostlyUppercaseHeadingText(text);
}

function isMostlyUppercaseHeadingText(text: string): boolean {
  const letters = text.match(/[A-Za-z]/g) ?? [];
  if (letters.length < 3) return false;
  const upperCount = letters.filter((ch) => ch >= 'A' && ch <= 'Z').length;
  return upperCount / letters.length >= 0.75;
}

interface ParsedListMarker {
  family: 'bullet' | 'ordered';
  normalizedMarker: string;
  body: string;
}

function parseListMarker(text: string): ParsedListMarker | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  // Never classify multi-level section numbers (e.g. "11.1 Introduction") as list items
  if (/^\d+\.\d+\s+/.test(trimmed)) {
    return null;
  }

  const bulletMatch = BULLET_LIST_RE.exec(trimmed);
  if (bulletMatch) {
    const markerChar = bulletMatch[1]!;
    const body = bulletMatch[2]!.trim();
    // Guard against mathematical unary operators like "- 2x = 4"
    if ((markerChar === '-' || markerChar === '+') && /^[\d(]/.test(body) && MATH_OPERATOR_RE.test(body)) {
      return null;
    }
    return {
      family: 'bullet',
      normalizedMarker: '-',
      body,
    };
  }

  const orderedMatch = ORDERED_LIST_RE.exec(trimmed);
  if (orderedMatch) {
    const rawMarker = orderedMatch[1]!;
    const body = orderedMatch[2]!.trim();
    if (/^\d{4}[.)]$/.test(rawMarker)) {
      // Years like "1905. Einstein..." are not list items
      return null;
    }
    const normalizedMarker = /^\(\d+\)$/.test(rawMarker) || /^\(?[a-zA-Z]\)$/.test(rawMarker)
      ? `- ${rawMarker}`
      : rawMarker;
    return {
      family: /^\d/.test(rawMarker) ? 'ordered' : 'bullet',
      normalizedMarker,
      body,
    };
  }

  return null;
}

function tryExtractListAndPrefixFromLines(lines: EffectiveLine[]): {
  prefixLines: EffectiveLine[];
  items: Array<{ marker: string; parts: string[]; lines: EffectiveLine[] }>;
} | null {
  const markers = lines.map((line, index) => ({
    index,
    line,
    parsed: parseListMarker(line.text),
  }));

  const markerHits = markers.filter(
    (m): m is { index: number; line: EffectiveLine; parsed: ParsedListMarker } => Boolean(m.parsed),
  );
  if (markerHits.length < 2) return null;

  // Pick dominant family & check shared indent within 16pt display tolerance
  const firstHit = markerHits[0]!;
  const sameFamilyHits = markerHits.filter((m) => m.parsed.family === firstHit.parsed.family);
  if (sameFamilyHits.length < 2) return null;

  const anchorX = sameFamilyHits[0]!.line.displayRect.x;
  const alignedHits = sameFamilyHits.filter((m) => Math.abs(m.line.displayRect.x - anchorX) <= 16);
  if (alignedHits.length < 2) return null;

  const alignedIndices = new Set(alignedHits.map((m) => m.index));
  const firstListIdx = alignedHits[0]!.index;
  const prefixLines = lines.slice(0, firstListIdx);

  const items: Array<{ marker: string; parts: string[]; lines: EffectiveLine[] }> = [];
  for (let i = firstListIdx; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (alignedIndices.has(i)) {
      const parsed = parseListMarker(line.text)!;
      items.push({
        marker: parsed.normalizedMarker,
        parts: [parsed.body],
        lines: [line],
      });
    } else if (items.length > 0) {
      const last = items[items.length - 1]!;
      last.parts.push(line.text);
      last.lines.push(line);
    }
  }

  return items.length >= 2 ? { prefixLines, items } : null;
}

function isConservativeUntypedEquationCandidate(
  lines: EffectiveLine[],
  combinedText: string,
): boolean {
  if (lines.length === 0 || lines.length > 3) return false;
  if (!combinedText || combinedText.length > 85) return false;
  if (!MATH_OPERATOR_RE.test(combinedText)) return false;

  const words = combinedText.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 14) return false;
  if (parseListMarker(combinedText) || CAPTION_LINE_RE.test(combinedText)) return false;

  const stopWordCount = words.filter((w) =>
    MATH_STOPWORDS.has(w.replace(/[^a-z]/gi, '').toLowerCase()),
  ).length;

  return stopWordCount <= 2 && stopWordCount / words.length < 0.3;
}

function formatTableBlockToMarkdown(table: OcrTableBlock): string {
  if (!table.rows || table.rows.length === 0) {
    return '';
  }

  const matrix = table.rows.map((row) =>
    (row.cells ?? []).map((cell) => escapeTableCellText(cell.text ?? '')),
  );

  if (matrix.length === 0 || matrix.every((r) => r.length === 0)) {
    return '';
  }

  const colCount = Math.max(...matrix.map((r) => r.length));
  if (colCount === 0) return '';

  const normalizedRows = matrix.map((r) => {
    const row = [...r];
    while (row.length < colCount) {
      row.push('');
    }
    return row;
  });

  const headerRow = normalizedRows[0]!;
  const separatorRow = Array.from({ length: colCount }, () => ':---');
  const dataRows = normalizedRows.slice(1);

  const lines: string[] = [
    `| ${headerRow.join(' | ')} |`,
    `| ${separatorRow.join(' | ')} |`,
  ];

  for (const row of dataRows) {
    lines.push(`| ${row.join(' | ')} |`);
  }

  return `${lines.join('\n')}\n`;
}

function unionPdfRects(a: PdfRect | undefined, b: PdfRect | undefined): PdfRect | undefined {
  if (!a) return b;
  if (!b) return a;
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function dedupeStrings(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)));
}

function resolveMarkedRegionsByPage(
  document: OcrDocumentResult | null | undefined,
  regions: OcrRegion[],
  pageGraph?: PageGraph<PageNode> | null,
): Map<number, OcrRegion[]> {
  const byPage = new Map<number, OcrRegion[]>();
  if (!regions || regions.length === 0) {
    return byPage;
  }

  const pageIndexById = new Map<PageId, number>();
  (document?.pages ?? []).forEach((page, arrayIndex) => {
    if (page.pageId) {
      pageIndexById.set(page.pageId, resolveOcrSourcePageIndex(page, arrayIndex));
    }
  });
  for (const outcome of document?.coverage?.outcomes ?? []) {
    if (outcome.pageId && Number.isInteger(outcome.pageIndex) && outcome.pageIndex >= 0) {
      pageIndexById.set(outcome.pageId, outcome.pageIndex);
    }
  }
  (pageGraph?.pages ?? []).forEach((node, idx) => {
    if (node.pageId) {
      const physicalIndex =
        Number.isInteger(node.currentIndex) && node.currentIndex >= 0 ? node.currentIndex : idx;
      pageIndexById.set(node.pageId, physicalIndex);
    }
  });

  for (const region of regions) {
    if (!region.exportMark) continue;
    const resolvedPageIndex =
      (region.pageId ? pageIndexById.get(region.pageId) : undefined) ?? region.pageIndex;
    if (!Number.isInteger(resolvedPageIndex) || resolvedPageIndex < 0) continue;
    const list = byPage.get(resolvedPageIndex) ?? [];
    list.push(region);
    byPage.set(resolvedPageIndex, list);
  }

  return byPage;
}

function getComparisonRectForPageItem(
  rect: PdfRect,
  page: OcrPageResult,
  viewportTransform?: OcrAffineTransform,
): PdfRect {
  if (!viewportTransform) return rect;
  if (page.geometryProvenance && page.geometryProvenance !== 'pdf-user-space-v2') {
    return rect;
  }
  return toDisplayRect(rect, viewportTransform);
}

function getComparisonRectForRegion(
  region: OcrRegion,
  viewportTransform?: OcrAffineTransform,
): PdfRect {
  if (!viewportTransform) return region.bbox;
  if (region.geometryProvenance && region.geometryProvenance !== 'pdf-user-space-v2') {
    return region.bbox;
  }
  return toDisplayRect(region.bbox, viewportTransform);
}

function rectCenterInRect(inner: PdfRect, outer: PdfRect, tolerance = 0.5): boolean {
  if (outer.width <= 0 || outer.height <= 0) return false;
  const cx = inner.x + inner.width / 2;
  const cy = inner.y + inner.height / 2;
  return (
    cx >= outer.x - tolerance
    && cx <= outer.x + outer.width + tolerance
    && cy >= outer.y - tolerance
    && cy <= outer.y + outer.height + tolerance
  );
}

function rectOverlapRatio(inner: PdfRect, outer: PdfRect): number {
  const ix1 = Math.max(inner.x, outer.x);
  const iy1 = Math.max(inner.y, outer.y);
  const ix2 = Math.min(inner.x + inner.width, outer.x + outer.width);
  const iy2 = Math.min(inner.y + inner.height, outer.y + outer.height);
  if (ix2 <= ix1 || iy2 <= iy1) return 0;
  const innerArea = inner.width * inner.height;
  if (innerArea <= 0) return 0;
  return ((ix2 - ix1) * (iy2 - iy1)) / innerArea;
}

function isRectCoveredByRegion(itemRect: PdfRect, regionRect: PdfRect): boolean {
  return rectCenterInRect(itemRect, regionRect, 0.5) || rectOverlapRatio(itemRect, regionRect) >= 0.55;
}

function findCoveringMarkedRegion(
  itemRect: PdfRect,
  markedRegions: NormalizedMarkedRegion[],
): NormalizedMarkedRegion | null {
  let best: NormalizedMarkedRegion | null = null;
  let bestScore = 0;

  for (const reg of markedRegions) {
    if (!isRectCoveredByRegion(itemRect, reg.comparisonRect)) continue;
    const overlap = rectOverlapRatio(itemRect, reg.comparisonRect);
    const centerBonus = rectCenterInRect(itemRect, reg.comparisonRect, 0.5) ? 1 : 0;
    const score = centerBonus + overlap;
    if (score > bestScore) {
      best = reg;
      bestScore = score;
    }
  }

  return best;
}

function projectSingleOcrBlock(input: {
  block: OcrAnyBlock;
  page: OcrPageResult;
  pageIndex: number;
  pageNumber: number;
  includeTables: boolean;
  includeReviewMarkers: boolean;
  allowVerticalGapSplit: boolean;
  corrMaps: PageCorrectionMaps;
  wordMap: Map<string, OcrWord>;
  ownedLines: OcrLine[];
  viewportTransform?: OcrAffineTransform;
  regions: OcrRegion[];
  effectiveLinesOverride?: EffectiveLine[];
  sourceWordIdsOverride?: string[];
  explicitBlockOverrideFlag?: boolean;
  idSuffix?: string;
}): ProjectedMarkdownBlock[] {
  const { block, page, pageIndex, pageNumber, corrMaps, viewportTransform } = input;
  if (block.type === 'table') {
    return projectTableBlock({
      block: block as OcrTableBlock,
      page,
      pageIndex,
      pageNumber,
      includeTables: input.includeTables,
      includeReviewMarkers: input.includeReviewMarkers,
      corrMaps,
      viewportTransform,
    });
  }

  const explicitBlockOverride = input.explicitBlockOverrideFlag ?? corrMaps.blockTargetIds.has(block.id);
  const effectiveLines =
    input.effectiveLinesOverride
    ?? resolveBlockEffectiveLines({
      block,
      page,
      ownedLines: input.ownedLines,
      wordMap: input.wordMap,
      corrMaps,
      explicitBlockOverride,
      viewportTransform,
    });
  if (effectiveLines.length === 0) return [];

  const sourceWordIds = input.sourceWordIdsOverride ?? [...(block.wordIds ?? [])];
  const sourceLineIds = explicitBlockOverride
    ? []
    : effectiveLines.map((l) => l.id).filter((id) => !id.startsWith('synthetic-'));
  const blockCorrIds = collectCorrectionIdsForBlock(
    block,
    effectiveLines,
    sourceWordIds,
    corrMaps,
    explicitBlockOverride,
  );
  const blockRect =
    input.effectiveLinesOverride
      ? effectiveLines.reduce<PdfRect | undefined>((acc, l) => unionPdfRects(acc, l.rawRect), undefined)
        ?? block.rect
        ?? block.bbox
      : block.rect ?? block.bbox;
  const blockId = input.idSuffix ? `${block.id}${input.idSuffix}` : block.id;

  if (block.type === 'heading') {
    const rawHeadingText = effectiveLines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
    if (!rawHeadingText) return [];
    return [
      {
        id: blockId,
        kind: 'heading',
        level: 3,
        markdown: `### ${escapeInlineMarkdownText(rawHeadingText)}`,
        rawText: rawHeadingText,
        pageIndex,
        pageNumber,
        pageId: block.pageId ?? page.pageId,
        bbox: blockRect,
        sourceBlockIds: [block.id],
        sourceLineIds,
        sourceWordIds,
        correctionIds: blockCorrIds,
      },
    ];
  }

  if (block.type === 'list') {
    const listMd = projectExplicitListBlock(effectiveLines);
    if (!listMd.markdown) return [];
    return [
      {
        id: blockId,
        kind: 'list',
        markdown: listMd.markdown,
        rawText: listMd.rawText,
        pageIndex,
        pageNumber,
        pageId: block.pageId ?? page.pageId,
        bbox: blockRect,
        sourceBlockIds: [block.id],
        sourceLineIds,
        sourceWordIds,
        correctionIds: blockCorrIds,
      },
    ];
  }

  if (block.type === 'caption') {
    const captionRaw = effectiveLines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
    if (!captionRaw) return [];
    return [
      {
        id: blockId,
        kind: 'caption',
        markdown: `*${escapeInlineMarkdownText(captionRaw)}*`,
        rawText: captionRaw,
        pageIndex,
        pageNumber,
        pageId: block.pageId ?? page.pageId,
        bbox: blockRect,
        sourceBlockIds: [block.id],
        sourceLineIds,
        sourceWordIds,
        correctionIds: blockCorrIds,
      },
    ];
  }

  if (block.type === 'equation' && !input.idSuffix) {
    const eqBlock = projectExplicitEquationBlock({
      block,
      effectiveLines,
      pageIndex,
      pageNumber,
      pageId: block.pageId ?? page.pageId,
      sourceLineIds,
      sourceWordIds,
      correctionIds: blockCorrIds,
      includeReviewMarkers: input.includeReviewMarkers,
      regions: input.regions,
    });
    return eqBlock ? [eqBlock] : [];
  }

  if (block.type === 'figure' && !input.idSuffix) {
    const rawFigText = effectiveLines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
    const rect = blockRect ?? { x: 0, y: 0, width: 0, height: 0 };
    const cropCandidate: ProjectedMarkdownCropCandidate = {
      id: `crop-${pageIndex}-${block.id}`,
      kind: 'figure',
      pageIndex,
      pageNumber,
      pageId: block.pageId ?? page.pageId,
      bbox: rect,
      sourceBlockIds: [block.id],
      sourceLineIds,
      correctionIds: blockCorrIds,
      reason: 'Figure block eligible for source crop export.',
      sourceText: rawFigText,
    };
    const suffix = rawFigText ? `: ${escapeInlineMarkdownText(rawFigText)}` : '';
    return [
      {
        id: blockId,
        kind: 'figure-review',
        markdown: input.includeReviewMarkers
          ? `> [Figure review needed (Page ${pageNumber}, id: ${block.id})${suffix}]`
          : escapeMarkdownParagraphText(rawFigText),
        rawText: rawFigText,
        pageIndex,
        pageNumber,
        pageId: block.pageId ?? page.pageId,
        bbox: rect,
        sourceBlockIds: [block.id],
        sourceLineIds,
        sourceWordIds,
        correctionIds: blockCorrIds,
        cropCandidate,
      },
    ];
  }

  const blockForUntyped: OcrAnyBlock = input.idSuffix
    ? { ...block, id: blockId, rect: blockRect, bbox: blockRect, type: block.type === 'equation' || block.type === 'figure' ? 'text' : block.type }
    : block;

  return projectUntypedBlock({
    block: blockForUntyped,
    effectiveLines,
    pageIndex,
    pageNumber,
    pageId: block.pageId ?? page.pageId,
    sourceWordIds,
    correctionIds: blockCorrIds,
    includeReviewMarkers: input.includeReviewMarkers,
    allowVerticalGapSplit: input.allowVerticalGapSplit,
    explicitBlockOverride: input.idSuffix ? false : explicitBlockOverride,
  });
}

function projectSingleOcrBlockWithMarkedRegions(input: {
  block: OcrAnyBlock;
  page: OcrPageResult;
  pageIndex: number;
  pageNumber: number;
  includeTables: boolean;
  includeReviewMarkers: boolean;
  allowVerticalGapSplit: boolean;
  corrMaps: PageCorrectionMaps;
  wordMap: Map<string, OcrWord>;
  ownedLines: OcrLine[];
  viewportTransform?: OcrAffineTransform;
  markedRegions: NormalizedMarkedRegion[];
  anchoredRegionIds: Set<string>;
}): PageProjectionSlot[] {
  const { block, page, viewportTransform, markedRegions, anchoredRegionIds } = input;

  if (block.type === 'table') {
    return projectTableBlockWithMarkedRegions({
      block: block as OcrTableBlock,
      page,
      pageIndex: input.pageIndex,
      pageNumber: input.pageNumber,
      includeTables: input.includeTables,
      includeReviewMarkers: input.includeReviewMarkers,
      corrMaps: input.corrMaps,
      viewportTransform,
      markedRegions,
      anchoredRegionIds,
    });
  }

  const explicitBlockOverride = input.corrMaps.blockTargetIds.has(block.id);
  const effectiveLines = resolveBlockEffectiveLines({
    block,
    page,
    ownedLines: input.ownedLines,
    wordMap: input.wordMap,
    corrMaps: input.corrMaps,
    explicitBlockOverride,
    viewportTransform,
  });

  if (effectiveLines.length === 0) {
    return [];
  }

  const rawBlockRect = block.rect ?? block.bbox;
  const blockCompRect = rawBlockRect
    ? getComparisonRectForPageItem(rawBlockRect, page, viewportTransform)
    : undefined;

  if (explicitBlockOverride && effectiveLines.length <= 1 && blockCompRect) {
    const matched = findCoveringMarkedRegion(blockCompRect, markedRegions);
    if (matched) {
      if (anchoredRegionIds.has(matched.region.id)) return [];
      anchoredRegionIds.add(matched.region.id);
      return [{ kind: 'region', regionId: matched.region.id }];
    }
  }

  type Piece =
    | { kind: 'lines'; lines: EffectiveLine[]; wordIds: string[] }
    | { kind: 'region'; region: NormalizedMarkedRegion };
  const pieces: Piece[] = [];
  let anyConsumed = false;

  const pushLines = (linesToAdd: EffectiveLine[], wordIdsToAdd: string[]) => {
    if (linesToAdd.length === 0) return;
    const prev = pieces[pieces.length - 1];
    if (prev?.kind === 'lines') {
      prev.lines.push(...linesToAdd);
      prev.wordIds.push(...wordIdsToAdd);
    } else {
      pieces.push({ kind: 'lines', lines: [...linesToAdd], wordIds: [...wordIdsToAdd] });
    }
  };

  for (const line of effectiveLines) {
    const isSynthetic = line.id.startsWith('synthetic-');
    const lineWords = !isSynthetic
      ? line.wordIds
        .map((wid) => input.wordMap.get(wid))
        .filter((w): w is OcrWord => Boolean(w && w.bbox && w.bbox.width > 0 && w.bbox.height > 0))
      : [];

    if (lineWords.length > 0 && !input.corrMaps.lineTargetIds.has(line.id)) {
      const sortedLineWords = [...lineWords].sort((a, b) => {
        const da = getComparisonRectForPageItem(a.bbox, page, viewportTransform);
        const db = getComparisonRectForPageItem(b.bbox, page, viewportTransform);
        return da.x - db.x;
      });
      const survivingWords: OcrWord[] = [];
      const consumedRegionsInLine: NormalizedMarkedRegion[] = [];

      for (const word of sortedLineWords) {
        const wordCompRect = getComparisonRectForPageItem(word.bbox, page, viewportTransform);
        const covering = findCoveringMarkedRegion(wordCompRect, markedRegions);
        if (covering) {
          anyConsumed = true;
          if (!consumedRegionsInLine.some((r) => r.region.id === covering.region.id)) {
            consumedRegionsInLine.push(covering);
          }
        } else {
          survivingWords.push(word);
        }
      }

      if (consumedRegionsInLine.length === 0) {
        pushLines([line], line.wordIds);
        continue;
      }

      if (survivingWords.length === 0) {
        for (const reg of consumedRegionsInLine) {
          pieces.push({ kind: 'region', region: reg });
        }
        continue;
      }

      // Partial line consumption (e.g. horizontal side-by-side diagram + text column):
      // Reconstruct surviving words cleanly in exact horizontal reading order relative to consumed region(s).
      const survivingText = survivingWords
        .map((w) => input.corrMaps.wordTextOverrides.get(w.id) ?? w.text)
        .filter(Boolean)
        .join(' ')
        .trim();

      if (!survivingText) {
        for (const reg of consumedRegionsInLine) {
          pieces.push({ kind: 'region', region: reg });
        }
        continue;
      }

      const survivingRawRect =
        survivingWords.reduce<PdfRect | undefined>((acc, w) => unionPdfRects(acc, w.bbox), undefined)
        ?? line.rawRect;
      const survivingDisplayRect =
        survivingWords.reduce<PdfRect | undefined>(
          (acc, w) => unionPdfRects(acc, getComparisonRectForPageItem(w.bbox, page, viewportTransform)),
          undefined,
        ) ?? line.displayRect;

      const survivingLine: EffectiveLine = {
        id: line.id,
        text: survivingText,
        displayRect: survivingDisplayRect,
        rawRect: survivingRawRect,
        wordIds: survivingWords.map((w) => w.id),
        correctionIds: dedupeStrings([
          ...(input.corrMaps.correctionIdsByTargetId.get(line.id) ?? []),
          ...survivingWords.flatMap((w) => input.corrMaps.correctionIdsByTargetId.get(w.id) ?? []),
        ]),
      };

      const survCenterX = survivingDisplayRect.x + survivingDisplayRect.width / 2;
      const beforeRegions = consumedRegionsInLine.filter(
        (r) => r.comparisonRect.x + r.comparisonRect.width / 2 <= survCenterX,
      );
      const afterRegions = consumedRegionsInLine.filter(
        (r) => r.comparisonRect.x + r.comparisonRect.width / 2 > survCenterX,
      );

      for (const r of beforeRegions) {
        pieces.push({ kind: 'region', region: r });
      }
      pushLines([survivingLine], survivingLine.wordIds);
      for (const r of afterRegions) {
        pieces.push({ kind: 'region', region: r });
      }
      continue;
    }

    const lineCompRect = isSynthetic
      ? line.displayRect
      : getComparisonRectForPageItem(line.rawRect, page, viewportTransform);
    const covering = findCoveringMarkedRegion(lineCompRect, markedRegions);
    if (covering) {
      anyConsumed = true;
      pieces.push({ kind: 'region', region: covering });
    } else {
      pushLines([line], line.wordIds);
    }
  }

  if (!anyConsumed) {
    const projected = projectSingleOcrBlock({
      block,
      page,
      pageIndex: input.pageIndex,
      pageNumber: input.pageNumber,
      includeTables: input.includeTables,
      includeReviewMarkers: input.includeReviewMarkers,
      allowVerticalGapSplit: input.allowVerticalGapSplit,
      corrMaps: input.corrMaps,
      wordMap: input.wordMap,
      ownedLines: input.ownedLines,
      viewportTransform,
      regions: markedRegions.map((m) => m.region),
      effectiveLinesOverride: effectiveLines,
    });
    return projected.map((b) => ({ kind: 'block', block: b }));
  }

  const out: PageProjectionSlot[] = [];
  let partCounter = 0;

  for (const piece of pieces) {
    if (piece.kind === 'region') {
      if (!anchoredRegionIds.has(piece.region.region.id)) {
        anchoredRegionIds.add(piece.region.region.id);
        out.push({ kind: 'region', regionId: piece.region.region.id });
      }
      continue;
    }

    partCounter += 1;
    const projectedChunk = projectSingleOcrBlock({
      block,
      page,
      pageIndex: input.pageIndex,
      pageNumber: input.pageNumber,
      includeTables: input.includeTables,
      includeReviewMarkers: input.includeReviewMarkers,
      allowVerticalGapSplit: input.allowVerticalGapSplit,
      corrMaps: input.corrMaps,
      wordMap: input.wordMap,
      ownedLines: input.ownedLines,
      viewportTransform,
      regions: markedRegions.map((m) => m.region),
      effectiveLinesOverride: piece.lines,
      sourceWordIdsOverride: dedupeStrings(piece.wordIds),
      explicitBlockOverrideFlag: false,
      idSuffix: `-part-${partCounter}`,
    });
    for (const projectedBlock of projectedChunk) {
      out.push({ kind: 'block', block: projectedBlock });
    }
  }

  return out;
}

function projectTableBlockWithMarkedRegions(input: {
  block: OcrTableBlock;
  page: OcrPageResult;
  pageIndex: number;
  pageNumber: number;
  includeTables: boolean;
  includeReviewMarkers: boolean;
  corrMaps: PageCorrectionMaps;
  viewportTransform?: OcrAffineTransform;
  markedRegions: NormalizedMarkedRegion[];
  anchoredRegionIds: Set<string>;
}): PageProjectionSlot[] {
  const { block, page, corrMaps, viewportTransform, markedRegions, anchoredRegionIds } = input;
  const blockCorrIds = new Set<string>(corrMaps.correctionIdsByTargetId.get(block.id) ?? []);

  if (corrMaps.blockTargetIds.has(block.id)) {
    const rawTableRect = block.rect ?? block.bbox;
    if (rawTableRect) {
      const compRect = getComparisonRectForPageItem(rawTableRect, page, viewportTransform);
      const covering = findCoveringMarkedRegion(compRect, markedRegions);
      if (covering) {
        if (anchoredRegionIds.has(covering.region.id)) return [];
        anchoredRegionIds.add(covering.region.id);
        return [{ kind: 'region', regionId: covering.region.id }];
      }
    }
    return projectTableBlock({
      block,
      page,
      pageIndex: input.pageIndex,
      pageNumber: input.pageNumber,
      includeTables: input.includeTables,
      includeReviewMarkers: input.includeReviewMarkers,
      corrMaps,
      viewportTransform,
    }).map((b) => ({ kind: 'block', block: b }));
  }

  let anyCellConsumed = false;
  const consumedRegions: NormalizedMarkedRegion[] = [];
  const survivingCellLines: EffectiveLine[] = [];

  (block.rows ?? []).forEach((row, rIdx) => {
    const rowSurvivingCells: Array<{ text: string; compRect: PdfRect; rawRect: PdfRect; id: string; corrIds: string[] }> = [];

    (row.cells ?? []).forEach((cell, cIdx) => {
      const cCorrIds = corrMaps.correctionIdsByTargetId.get(cell.id) ?? [];
      for (const cid of cCorrIds) blockCorrIds.add(cid);
      const text = (corrMaps.cellTextOverrides.get(cell.id) ?? cell.text ?? '').trim();
      const rawCellRect = cell.bbox ?? block.rect ?? block.bbox ?? { x: 0, y: 0, width: 0, height: 0 };
      const cellCompRect = getComparisonRectForPageItem(rawCellRect, page, viewportTransform);
      const covering = findCoveringMarkedRegion(cellCompRect, markedRegions);

      if (covering) {
        anyCellConsumed = true;
        if (!consumedRegions.some((r) => r.region.id === covering.region.id)) {
          consumedRegions.push(covering);
        }
        return;
      }

      if (text) {
        rowSurvivingCells.push({
          id: cell.id || `${block.id}-r${rIdx}-c${cIdx}`,
          text,
          compRect: cellCompRect,
          rawRect: rawCellRect,
          corrIds: cCorrIds,
        });
      }
    });

    if (rowSurvivingCells.length > 0) {
      rowSurvivingCells.sort((a, b) => a.compRect.x - b.compRect.x);
      const rowText = rowSurvivingCells.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim();
      const rowCompRect = rowSurvivingCells.reduce<PdfRect | undefined>(
        (acc, c) => unionPdfRects(acc, c.compRect),
        undefined,
      ) ?? { x: 0, y: 0, width: 0, height: 0 };
      const rowRawRect = rowSurvivingCells.reduce<PdfRect | undefined>(
        (acc, c) => unionPdfRects(acc, c.rawRect),
        undefined,
      ) ?? { x: 0, y: 0, width: 0, height: 0 };
      survivingCellLines.push({
        id: `${block.id}-surv-r${rIdx}`,
        text: rowText,
        displayRect: rowCompRect,
        rawRect: rowRawRect,
        wordIds: [],
        correctionIds: dedupeStrings(rowSurvivingCells.flatMap((c) => c.corrIds)),
      });
    }
  });

  if (!anyCellConsumed) {
    const tableRawRect = block.rect ?? block.bbox;
    if (tableRawRect) {
      const tableCompRect = getComparisonRectForPageItem(tableRawRect, page, viewportTransform);
      const wholeCovering = findCoveringMarkedRegion(tableCompRect, markedRegions);
      if (wholeCovering) {
        if (anchoredRegionIds.has(wholeCovering.region.id)) return [];
        anchoredRegionIds.add(wholeCovering.region.id);
        return [{ kind: 'region', regionId: wholeCovering.region.id }];
      }
    }
    return projectTableBlock({
      block,
      page,
      pageIndex: input.pageIndex,
      pageNumber: input.pageNumber,
      includeTables: input.includeTables,
      includeReviewMarkers: input.includeReviewMarkers,
      corrMaps,
      viewportTransform,
    }).map((b) => ({ kind: 'block', block: b }));
  }

  const slots: PageProjectionSlot[] = [];
  const emittedSurvivingRect = survivingCellLines.reduce<PdfRect | undefined>(
    (acc, l) => unionPdfRects(acc, l.displayRect),
    undefined,
  );
  const survCenterX = emittedSurvivingRect ? emittedSurvivingRect.x + emittedSurvivingRect.width / 2 : 0;
  const survCenterY = emittedSurvivingRect ? emittedSurvivingRect.y + emittedSurvivingRect.height / 2 : 0;

  const beforeRegions: NormalizedMarkedRegion[] = [];
  const afterRegions: NormalizedMarkedRegion[] = [];

  for (const reg of consumedRegions) {
    if (!emittedSurvivingRect) {
      beforeRegions.push(reg);
      continue;
    }
    const regCenterY = reg.comparisonRect.y + reg.comparisonRect.height / 2;
    const regCenterX = reg.comparisonRect.x + reg.comparisonRect.width / 2;
    const sameRowBand =
      Math.abs(regCenterY - survCenterY) <= Math.max(reg.comparisonRect.height, emittedSurvivingRect.height) * 0.65;
    if ((sameRowBand && regCenterX <= survCenterX) || (!sameRowBand && regCenterY <= survCenterY)) {
      beforeRegions.push(reg);
    } else {
      afterRegions.push(reg);
    }
  }

  for (const reg of beforeRegions) {
    if (!anchoredRegionIds.has(reg.region.id)) {
      anchoredRegionIds.add(reg.region.id);
      slots.push({ kind: 'region', regionId: reg.region.id });
    }
  }

  if (survivingCellLines.length > 0) {
    const survivingTableRect =
      survivingCellLines.reduce<PdfRect | undefined>((acc, l) => unionPdfRects(acc, l.rawRect), undefined)
      ?? block.rect
      ?? block.bbox
      ?? { x: 0, y: 0, width: 0, height: 0 };
    const survBlocks = projectUntypedBlock({
      block: {
        ...block,
        id: `${block.id}-surviving`,
        type: 'text',
        rect: survivingTableRect,
        bbox: survivingTableRect,
      },
      effectiveLines: survivingCellLines,
      pageIndex: input.pageIndex,
      pageNumber: input.pageNumber,
      pageId: block.pageId ?? page.pageId,
      sourceWordIds: [],
      correctionIds: Array.from(blockCorrIds),
      includeReviewMarkers: input.includeReviewMarkers,
      allowVerticalGapSplit: Boolean(viewportTransform),
      explicitBlockOverride: false,
    });
    for (const sb of survBlocks) {
      slots.push({ kind: 'block', block: sb });
    }
  }

  for (const reg of afterRegions) {
    if (!anchoredRegionIds.has(reg.region.id)) {
      anchoredRegionIds.add(reg.region.id);
      slots.push({ kind: 'region', regionId: reg.region.id });
    }
  }

  return slots;
}

function consolidateSlotRuns(input: {
  slots: PageProjectionSlot[];
  page: OcrPageResult | null;
  pageIndex: number;
  pageNumber: number;
  viewportTransform?: OcrAffineTransform;
  includeReviewMarkers: boolean;
  markedRegions: NormalizedMarkedRegion[];
}): PageProjectionSlot[] {
  const { slots, page, viewportTransform, markedRegions } = input;
  const out: PageProjectionSlot[] = [];
  const isBottomLeftWithoutTransform =
    !viewportTransform
    && Boolean(page && (page.geometryProvenance === 'pdf-user-space-v2' || page.orientationDeg));

  let run: ProjectedMarkdownBlock[] = [];
  const flushRun = () => {
    if (run.length === 0) return;
    const processed = page
      ? consolidatePageBlocks({
        blocks: run,
        page,
        pageIndex: input.pageIndex,
        pageNumber: input.pageNumber,
        viewportTransform,
        includeReviewMarkers: input.includeReviewMarkers,
        canUseVerticalDisplayGap: !isBottomLeftWithoutTransform,
      })
      : run;

    for (const blk of processed) {
      if (
        (blk.kind === 'equation-review' || blk.kind === 'complex-table-review' || blk.kind === 'figure-review')
        && blk.bbox
        && page
      ) {
        const blkCompRect = getComparisonRectForPageItem(blk.bbox, page, viewportTransform);
        const overlapsExplicit = markedRegions.some(
          (m) =>
            isRectCoveredByRegion(blkCompRect, m.comparisonRect)
            || rectOverlapRatio(m.comparisonRect, blkCompRect) >= 0.4,
        );
        if (overlapsExplicit) {
          continue;
        }
      }
      out.push({ kind: 'block', block: blk });
    }
    run = [];
  };

  for (const slot of slots) {
    if (slot.kind === 'block') {
      run.push(slot.block);
    } else {
      flushRun();
      out.push(slot);
    }
  }
  flushRun();
  return out;
}

function findSlotReadingOrderInsertIndex(
  slots: PageProjectionSlot[],
  targetMeta: NormalizedMarkedRegion,
  page: OcrPageResult | null,
  viewportTransform?: OcrAffineTransform,
): number {
  let firstNonCoverageIndex = 0;
  while (firstNonCoverageIndex < slots.length) {
    const candidateSlot = slots[firstNonCoverageIndex];
    if (candidateSlot?.kind === 'block' && candidateSlot.block.kind === 'coverage-marker') {
      firstNonCoverageIndex += 1;
    } else {
      break;
    }
  }

  const slotEntries = slots.slice(firstNonCoverageIndex);
  if (slotEntries.length === 0) {
    return firstNonCoverageIndex;
  }

  const getSlotRect = (slot: PageProjectionSlot): PdfRect | undefined => {
    if (slot.kind === 'block') return slot.block.bbox;
    return targetMeta.region.id === slot.regionId ? targetMeta.region.bbox : undefined;
  };

  if (page && page.blocks && page.blocks.length > 0 && viewportTransform) {
    const proxyBlocks: OcrBlock[] = [];
    const slotKeyPrefix = '__slot__';
    slotEntries.forEach((slot, idx) => {
      const r = getSlotRect(slot);
      if (r) {
        proxyBlocks.push({
          id: `${slotKeyPrefix}${idx}`,
          type: 'text',
          text: slot.kind === 'block' ? slot.block.rawText : '',
          confidence: 1,
          rect: r,
        });
      }
    });
    const targetId = '__target_region__';
    proxyBlocks.push({
      id: targetId,
      type: 'text',
      text: '',
      confidence: 1,
      rect: targetMeta.region.bbox,
    });
    const sorted = sortPageBlocksInReadingOrder({
      ...page,
      blocks: proxyBlocks,
    });
    const sortedBlocks = sorted.blocks ?? [];
    const targetPos = sortedBlocks.findIndex((b) => b.id === targetId);
    if (targetPos >= 0) {
      for (let i = targetPos + 1; i < sortedBlocks.length; i += 1) {
        const nextId = sortedBlocks[i]?.id;
        if (nextId?.startsWith(slotKeyPrefix)) {
          const origIdx = Number(nextId.slice(slotKeyPrefix.length));
          if (Number.isInteger(origIdx) && origIdx >= 0) {
            return firstNonCoverageIndex + origIdx;
          }
        }
      }
      return slots.length;
    }
  }

  // Fallback direct comparison ordering by vertical band then horizontal X
  const targetComp = targetMeta.comparisonRect;
  for (let i = 0; i < slotEntries.length; i += 1) {
    const slotRect = getSlotRect(slotEntries[i]!);
    if (!slotRect) continue;
    const compRect = page
      ? getComparisonRectForPageItem(slotRect, page, viewportTransform)
      : slotRect;
    const sameRowBand =
      Math.abs(compRect.y - targetComp.y) <= Math.max(compRect.height, targetComp.height) * 0.5;
    if ((!sameRowBand && compRect.y > targetComp.y) || (sameRowBand && compRect.x > targetComp.x)) {
      return firstNonCoverageIndex + i;
    }
  }

  return slots.length;
}

function formatExportMarkLabel(kind: OcrRegionExportMark): string {
  if (kind === 'equation') return 'Equation';
  if (kind === 'figure') return 'Figure';
  return 'Complex table';
}

function normalizeConfirmedLatex(latex: string): string {
  const trimmed = latex.trim();
  const wrappedBlockMatch = trimmed.match(/^\$\$\s*([\s\S]*?)\s*\$\$$/);
  if (wrappedBlockMatch && wrappedBlockMatch[1]) {
    return wrappedBlockMatch[1].trim();
  }
  return trimmed;
}

function buildProjectedMarkedRegionBlock(input: {
  meta: NormalizedMarkedRegion;
  assetMode: MarkdownExportAssetMode;
  pageNumber: number;
  cropOrdinal?: number;
}): { block: ProjectedMarkdownBlock; zipCrop?: ProjectedZipCropRequest } {
  const { meta, assetMode, pageNumber, cropOrdinal } = input;
  const { region, exportMark, resolvedEquation } = meta;

  if (resolvedEquation && region.reviewedLatex) {
    const normalizedLatex = normalizeConfirmedLatex(region.reviewedLatex);
    return {
      block: {
        id: `region-${region.id}`,
        kind: 'equation-confirmed',
        markdown: `$$\n${normalizedLatex}\n$$`,
        rawText: normalizedLatex,
        pageIndex: meta.pageIndex,
        pageNumber,
        pageId: meta.pageId,
        bbox: region.bbox,
        sourceBlockIds: [],
        sourceLineIds: [],
        sourceWordIds: [],
        correctionIds: [],
        regionId: region.id,
      },
    };
  }

  const ordinal = cropOrdinal ?? 1;
  const humanKind = formatExportMarkLabel(exportMark);
  const assetPath = `assets/page-${pageNumber}-${ordinal}.png`;
  const altText = `${humanKind} (Page ${pageNumber}, ${region.id})`;

  const zipCrop: ProjectedZipCropRequest = {
    id: `zip-crop-${pageNumber}-${ordinal}`,
    regionId: region.id,
    kind: exportMark,
    pageIndex: meta.pageIndex,
    pageNumber,
    pageId: meta.pageId,
    bbox: region.bbox,
    geometryProvenance: region.geometryProvenance,
    ordinal,
    assetPath,
    altText,
  };

  const cropCandidate: ProjectedMarkdownCropCandidate = {
    id: `crop-region-${pageNumber}-${ordinal}-${region.id}`,
    kind: exportMark,
    pageIndex: meta.pageIndex,
    pageNumber,
    pageId: meta.pageId,
    bbox: region.bbox,
    sourceBlockIds: [],
    sourceLineIds: [],
    correctionIds: [],
    reason:
      exportMark === 'equation'
        ? 'Unconfirmed equation region exported with source crop placeholder.'
        : `${humanKind} region marked for source crop export.`,
    sourceText: '',
    regionId: region.id,
    ...(assetMode === 'zip' ? { assetPath } : {}),
  };

  const standaloneMarker =
    exportMark === 'equation'
      ? `> [Unresolved Equation (Page ${pageNumber}, region: ${region.id}) — confirm LaTeX or export Markdown ZIP for source crop.]`
      : `> [Unresolved ${humanKind} (Page ${pageNumber}, region: ${region.id}) — export Markdown ZIP for source crop.]`;

  const markdown =
    assetMode === 'zip'
      ? `![${escapeInlineMarkdownText(altText)}](${assetPath})`
      : standaloneMarker;

  const blockKind: ProjectedMarkdownBlockKind =
    exportMark === 'equation'
      ? 'equation-review'
      : exportMark === 'figure'
        ? 'figure-review'
        : 'complex-table-review';

  return {
    block: {
      id: `region-${region.id}`,
      kind: blockKind,
      markdown,
      rawText: '',
      pageIndex: meta.pageIndex,
      pageNumber,
      pageId: meta.pageId,
      bbox: region.bbox,
      sourceBlockIds: [],
      sourceLineIds: [],
      sourceWordIds: [],
      correctionIds: [],
      cropCandidate,
      regionId: region.id,
      ...(assetMode === 'zip' ? { assetPath } : {}),
    },
    zipCrop,
  };
}

export { formatTableBlockToMarkdown as serializeTableBlockToMarkdown };
