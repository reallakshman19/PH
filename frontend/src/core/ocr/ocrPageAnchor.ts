import { detachChartLocations } from '../chart/chartCodec';
import type { PageGraph, PageId, PageNode, PageRotation } from '../pages/types';
import type { PdfRect } from '../writer-v2/types';
import { finalizeCoverageSnapshot } from './ocrCoverage';
import {bindNativeReadingReferences,cloneNativeStoredReadingReferences} from './nativeStoredReadingRefs';
import {
  cloneOcrAffineTransform,
  cloneNativeLineBaseline,
  rotateViewportTransformClockwise,
} from './ocrViewportGeometry';
import type { OcrCorrection } from './ocrCorrections';
import type { OcrRegion } from './ocrRegionModel';
import type {
  OcrAnyBlock,
  OcrDiagnostic,
  OcrDocumentCoverage,
  OcrDocumentResult,
  OcrPageCoverageEntry,
  OcrPageResult,
  OcrReviewFocus,
} from './types';

export interface OcrPageAnchoredState {
  documentFingerprint: string | null;
  result: OcrDocumentResult | null;
  corrections: OcrCorrection[];
  regions: OcrRegion[];
  selectedPageIndexes: number[];
  reviewFocus: OcrReviewFocus | null;
}

export interface OcrPageGraphChangeOptions {
  /**
   * Drop OCR state on these pages even if the PageId survives.
   * Used when REPLACE_PAGE swaps the underlying content.
   */
  dropPageIds?: readonly PageId[];
}

export function pageIdForOcrPageIndex(
  graph: PageGraph<PageNode> | null,
  pageIndex: number,
): PageId | undefined {
  if (!graph || !Number.isInteger(pageIndex) || pageIndex < 0) return undefined;
  return graph.pages[pageIndex]?.pageId;
}

export function pageIndexForOcrPageId(
  graph: PageGraph<PageNode> | null,
  pageId: PageId | undefined,
): number | undefined {
  if (!graph || !pageId) return undefined;
  const index = graph.pages.findIndex((page) => page.pageId === pageId);
  return index >= 0 ? index : undefined;
}

export function normalizeOcrPageAnchoredState(
  state: OcrPageAnchoredState,
  graph: PageGraph<PageNode> | null,
): OcrPageAnchoredState {
  if (!graph) return cloneOcrPageAnchoredState(state);

  const result = state.result
    ? normalizeOcrDocumentResultPageAnchors(state.result, graph)
    : null;

  const corrections = state.corrections.flatMap((correction) => {
    const anchored = normalizePageIndexAnchor(
      correction.pageId,
      correction.pageIndex,
      graph,
    );
    if (!anchored) return [];
    return [{
      ...correction,
      pageId: anchored.pageId,
      pageIndex: anchored.pageIndex,
      bbox: { ...correction.bbox },
    }];
  });

  const regions = state.regions.flatMap((region) => {
    const anchored = normalizePageIndexAnchor(
      region.pageId,
      region.pageIndex,
      graph,
    );
    if (!anchored) return [];
    return [{
      ...region,
      pageId: anchored.pageId,
      pageIndex: anchored.pageIndex,
      bbox: { ...region.bbox },
    }];
  });

  const reviewFocus = state.reviewFocus
    ? normalizeOcrReviewFocus(state.reviewFocus, graph)
    : null;

  const selectedPageIds = state.selectedPageIndexes.flatMap((pageIndex) => {
    const pageId = pageIdForOcrPageIndex(graph, pageIndex);
    return pageId ? [pageId] : [];
  });

  return {
    documentFingerprint: state.documentFingerprint,
    result,
    corrections,
    regions,
    selectedPageIndexes: pageIndexesForIds(graph, selectedPageIds),
    reviewFocus,
  };
}

export function normalizeOcrDocumentResultPageAnchors(
  document: OcrDocumentResult,
  graph: PageGraph<PageNode>,
): OcrDocumentResult {
  const pages = document.pages.flatMap((page) => {
    const fallbackIndex = page.pageIndex ?? page.pageNumber - 1;
    const anchored = normalizePageIndexAnchor(page.pageId, fallbackIndex, graph);
    if (!anchored) return [];

    return [cloneOcrPageResult(page, {
      pageId: anchored.pageId,
      pageIndex: anchored.pageIndex,
      pageNumber: anchored.pageIndex + 1,
    })];
  });

  const coverage = document.coverage
    ? normalizeOcrDocumentCoverageAnchors(document.coverage, graph)
    : undefined;

  return {
    ...document,
    pages,
    diagnostics: document.diagnostics.map((diagnostic) =>
      normalizeDiagnosticAnchor(diagnostic, graph),
    ),
    ...(coverage ? { coverage } : {}),
  };
}

export function reanchorOcrPageStateAfterPageGraphChange(
  state: OcrPageAnchoredState,
  beforeGraph: PageGraph<PageNode>,
  afterGraph: PageGraph<PageNode>,
  options: OcrPageGraphChangeOptions = {},
): OcrPageAnchoredState {
  const before = normalizeOcrPageAnchoredState(state, beforeGraph);
  // PDF /Rotate changes the display viewport, not original PDF user space.
  const nativeResultIds = new Set(
    before.result?.pages
      .filter((page) => page.geometryProvenance === 'pdf-user-space-v2' && page.pageId)
      .map((page) => page.pageId!) ?? [],
  );
  const dropped = new Set(options.dropPageIds ?? []);
  const survivingPageIds = new Set(afterGraph.pages.map((page) => page.pageId));

  const result = before.result
    ? {
        ...before.result,
        pages: before.result.pages.flatMap((page) => {
          if (!page.pageId || dropped.has(page.pageId) || !survivingPageIds.has(page.pageId)) {
            return [];
          }

          const nextIndex = pageIndexForOcrPageId(afterGraph, page.pageId);
          if (nextIndex === undefined) return [];

          const beforeNode = pageNodeById(beforeGraph, page.pageId);
          const afterNode = pageNodeById(afterGraph, page.pageId);
          if (!beforeNode || !afterNode) return [];

          const rotationDelta = rotationDeltaDegrees(
            beforeNode.rotation,
            afterNode.rotation,
          );

          return [
            transformOcrPageResult(
              page,
              page.pageId,
              nextIndex,
              rotationDelta,
              effectivePageWidth(beforeNode),
              effectivePageHeight(beforeNode),
            ),
          ];
        }),
        diagnostics: before.result.diagnostics.flatMap((diagnostic) => {
          if (!diagnostic.pageId) {
            return [{ ...diagnostic }];
          }
          if (dropped.has(diagnostic.pageId) || !survivingPageIds.has(diagnostic.pageId)) {
            return [];
          }
          const nextIndex = pageIndexForOcrPageId(afterGraph, diagnostic.pageId);
          return nextIndex === undefined
            ? []
            : [{ ...diagnostic, pageIndex: nextIndex }];
        }),
        ...(before.result.coverage
          ? {
              coverage: reanchorOcrCoverageAfterPageGraphChange(
                before.result.coverage,
                beforeGraph,
                afterGraph,
                dropped,
              ),
            }
          : {}),
      }
    : null;

  const corrections = before.corrections.flatMap((correction) =>
    transformIndependentAnchor(
      correction,
      beforeGraph,
      afterGraph,
      dropped,
      (value, rotationDelta, beforePage) => ({
        ...value,
        bbox: nativeResultIds.has(value.pageId!)
          ? { ...value.bbox }
          : transformRectForRotation(
              value.bbox,
              effectivePageWidth(beforePage),
              effectivePageHeight(beforePage),
              rotationDelta,
            ),
      }),
    ),
  );

  const regions = before.regions.flatMap((region) =>
    transformIndependentAnchor(
      region,
      beforeGraph,
      afterGraph,
      dropped,
      (value, rotationDelta, beforePage) => ({
        ...value,
        ...(rotationDelta&&value.chartDraft?{chartDraft:detachChartLocations(value.chartDraft)}:{}),
        bbox: value.geometryProvenance === 'pdf-user-space-v2'
          ? { ...value.bbox }
          : transformRectForRotation(
              value.bbox,
              effectivePageWidth(beforePage),
              effectivePageHeight(beforePage),
              rotationDelta,
            ),
      }),
    ),
  );

  const reviewFocus = before.reviewFocus
    ? transformReviewFocus(
        before.reviewFocus,
        beforeGraph,
        afterGraph,
        dropped,
        nativeResultIds,
      )
    : null;

  const selectedIds = before.selectedPageIndexes.flatMap((pageIndex) => {
    const pageId = pageIdForOcrPageIndex(beforeGraph, pageIndex);
    return pageId && !dropped.has(pageId) ? [pageId] : [];
  });

  return {
    documentFingerprint: before.documentFingerprint,
    result,
    corrections,
    regions,
    selectedPageIndexes: pageIndexesForIds(afterGraph, selectedIds),
    reviewFocus,
  };
}

export function rekeyOcrPageAnchoredState(
  state: OcrPageAnchoredState,
  documentFingerprint: string,
): OcrPageAnchoredState {
  const hasBoundState = Boolean(
    state.documentFingerprint
    || state.result
    || state.corrections.length > 0
    || state.regions.length > 0
    || state.selectedPageIndexes.length > 0
    || state.reviewFocus,
  );
  const nextDocumentFingerprint = hasBoundState ? documentFingerprint : null;

  return {
    documentFingerprint: nextDocumentFingerprint,
    result: state.result
      ? {
          ...state.result,
          documentFingerprint: nextDocumentFingerprint ?? documentFingerprint,
          ...(state.result.coverage
            ? {
                coverage: {
                  ...state.result.coverage,
                  documentFingerprint: nextDocumentFingerprint ?? documentFingerprint,
                },
              }
            : {}),
        }
      : null,
    corrections: state.corrections.map((correction) => ({
      ...correction,
      documentFingerprint,
      bbox: { ...correction.bbox },
    })),
    regions: state.regions.map((region) => ({
      ...region,
      documentFingerprint,
      bbox: { ...region.bbox },
    })),
    selectedPageIndexes: [...state.selectedPageIndexes],
    reviewFocus: state.reviewFocus
      ? {
          ...state.reviewFocus,
          documentFingerprint,
          bbox: { ...state.reviewFocus.bbox },
        }
      : null,
  };
}

export function cloneOcrPageAnchoredState(
  state: OcrPageAnchoredState,
): OcrPageAnchoredState {
  return {
    documentFingerprint: state.documentFingerprint,
    result: state.result ? cloneOcrDocumentResult(state.result) : null,
    corrections: state.corrections.map((correction) => ({
      ...correction,
      bbox: { ...correction.bbox },
    })),
    regions: state.regions.map((region) => ({
      ...region,
      bbox: { ...region.bbox },
    })),
    selectedPageIndexes: [...state.selectedPageIndexes],
    reviewFocus: state.reviewFocus
      ? {
          ...state.reviewFocus,
          bbox: { ...state.reviewFocus.bbox },
        }
      : null,
  };
}

function normalizeOcrReviewFocus(
  focus: OcrReviewFocus,
  graph: PageGraph<PageNode>,
): OcrReviewFocus | null {
  const anchored = normalizePageIndexAnchor(focus.pageId, focus.pageIndex, graph);
  if (!anchored) return null;

  return {
    ...focus,
    pageId: anchored.pageId,
    pageIndex: anchored.pageIndex,
    bbox: { ...focus.bbox },
  };
}

function transformReviewFocus(
  focus: OcrReviewFocus,
  beforeGraph: PageGraph<PageNode>,
  afterGraph: PageGraph<PageNode>,
  dropped: ReadonlySet<PageId>,
  nativeResultIds: ReadonlySet<PageId>,
): OcrReviewFocus | null {
  if (!focus.pageId || dropped.has(focus.pageId)) return null;
  const beforePage = pageNodeById(beforeGraph, focus.pageId);
  const afterPage = pageNodeById(afterGraph, focus.pageId);
  if (!beforePage || !afterPage) return null;

  const nextIndex = pageIndexForOcrPageId(afterGraph, focus.pageId);
  if (nextIndex === undefined) return null;

  const delta = rotationDeltaDegrees(beforePage.rotation, afterPage.rotation);
  return {
    ...focus,
    pageIndex: nextIndex,
    bbox: nativeResultIds.has(focus.pageId)
      ? { ...focus.bbox }
      : transformRectForRotation(
          focus.bbox,
          effectivePageWidth(beforePage),
          effectivePageHeight(beforePage),
          delta,
        ),
  };
}

export function remapOcrCropState(
  state: OcrPageAnchoredState,
  changes: ReadonlyMap<number, import('@/core/pdf-mutation/pdfMarginCropping').PageCropChange>,
): OcrPageAnchoredState {
  const nativePages = new Set(state.result?.pages.filter(page => page.geometryProvenance === 'pdf-user-space-v2')
    .map(page => page.pageIndex ?? page.pageNumber - 1));
  const move = (rect: PdfRect, index: number, native: boolean) => {
    const change = changes.get(index);
    return change && !native ? { ...rect, x: rect.x + change.shift.x, y: rect.y + change.shift.y } : rect;
  };
  const focus = state.reviewFocus;
  return {
    ...state,
    corrections: state.corrections.map(item => ({ ...item, bbox: move(item.bbox, item.pageIndex, nativePages.has(item.pageIndex)) })),
    regions: state.regions.map(item => ({ ...item, bbox: move(item.bbox, item.pageIndex, item.geometryProvenance === 'pdf-user-space-v2') })),
    reviewFocus: focus ? { ...focus, bbox: move(focus.bbox, focus.pageIndex, nativePages.has(focus.pageIndex)) } : null,
    result: state.result ? {
      ...state.result,
      pages: state.result.pages.map(page => {
        const index = page.pageIndex ?? page.pageNumber - 1;
        const change = changes.get(index);
        return change && page.pageId ? transformOcrPageResult(page, page.pageId, index, 0, 0, 0, change) : page;
      }),
    } : null,
  };
}

export function transformOcrPageResult(
  page: OcrPageResult,
  pageId: PageId | undefined,
  pageIndex: number,
  rotationDelta: number,
  fallbackWidth = 0,
  fallbackHeight = 0,
  crop?: import('@/core/pdf-mutation/pdfMarginCropping').PageCropChange,
): OcrPageResult {
  const width =
    typeof page.width === 'number' && page.width > 0
      ? page.width
      : fallbackWidth;
  const height =
    typeof page.height === 'number' && page.height > 0
      ? page.height
      : fallbackHeight;
  const nativePdfSpace = page.geometryProvenance === 'pdf-user-space-v2';
  const rotateRect = (rect: PdfRect) =>
    nativePdfSpace
      ? { ...rect }
      : crop ? { ...rect, x: rect.x + crop.shift.x, y: rect.y + crop.shift.y }
        : transformRectForRotation(rect, width, height, rotationDelta);
  const existingViewport = cloneOcrAffineTransform(page.viewportTransform);
  // PDF-space objects stay fixed, but width/height describe the display
  // viewport when its transform is measured (including PDF UserUnit).
  const measuredNativeViewport = nativePdfSpace && !!existingViewport;
  const swapsDimensions =
    (!nativePdfSpace || measuredNativeViewport) && (rotationDelta === 90 || rotationDelta === 270);
  const beforeVpW = measuredNativeViewport && width > 0 ? width : fallbackWidth > 0 ? fallbackWidth : width;
  const beforeVpH = measuredNativeViewport && height > 0 ? height : fallbackHeight > 0 ? fallbackHeight : height;
  const viewportTransform =
    existingViewport
      ? (nativePdfSpace && rotationDelta !== 0
          ? rotateViewportTransformClockwise(
              existingViewport,
              beforeVpW,
              beforeVpH,
              rotationDelta,
            )
          : crop ? [existingViewport[0], existingViewport[1], existingViewport[2], existingViewport[3],
              existingViewport[4] + crop.shift.x, existingViewport[5] + crop.shift.y] as const
            : existingViewport)
      : undefined;

  const words = page.words?.map((word) => ({
    ...word,
    pageId,
    pageIndex,
    bbox: rotateRect(word.bbox),
  }));

  const lines = page.lines?.map((line) => ({
    ...line,
    pageId,
    pageIndex,
    bbox: rotateRect(line.bbox),
    rect: line.rect ? rotateRect(line.rect) : undefined,
    wordIds: [...line.wordIds],
    nativeBaseline: nativePdfSpace&&line.source==='native-pdf'?cloneNativeLineBaseline(line.nativeBaseline):undefined,
  }));

  const blocks = page.blocks.map((block) => {
    const common = {
      ...block,
      pageId,
      pageIndex,
      bbox: block.bbox ? rotateRect(block.bbox) : undefined,
      rect: rotateRect(block.rect),
      lineIds: block.lineIds ? [...block.lineIds] : undefined,
      wordIds: block.wordIds ? [...block.wordIds] : undefined,
    };

    if (block.type !== 'table') {
      return common;
    }

    return {
      ...common,
      rows: block.rows?.map((row) => ({
        ...row,
        cells: row.cells.map((cell) => ({
          ...cell,
          bbox: rotateRect(cell.bbox),
        })),
      })),
    };
  }) as OcrAnyBlock[];

  return {
    ...page,
    pageId,
    pageIndex,
    pageNumber: pageIndex + 1,
    width: crop && (!nativePdfSpace || measuredNativeViewport) ? crop.displayWidth : swapsDimensions ? height : width,
    height: crop && (!nativePdfSpace || measuredNativeViewport) ? crop.displayHeight : swapsDimensions ? width : height,
    ...(viewportTransform ? { viewportTransform } : {}),
    orientationDeg: page.orientationDeg,
    nativeStoredReadingReferences:bindNativeReadingReferences(page,pageId),
    words,
    lines,
    blocks,
    diagnostics: page.diagnostics?.map((diagnostic) => ({
      ...diagnostic,
      pageId,
      pageIndex,
    })),
  };
}

function cloneOcrPageResult(
  page: OcrPageResult,
  patch: Pick<OcrPageResult, 'pageId' | 'pageIndex' | 'pageNumber'>,
): OcrPageResult {
  return transformOcrPageResult(
    page,
    patch.pageId as PageId,
    patch.pageIndex ?? patch.pageNumber - 1,
    0,
  );
}

function cloneOcrDocumentResult(document: OcrDocumentResult): OcrDocumentResult {
  return {
    ...document,
    pages: document.pages.map((page) => {
      const pageId = page.pageId;
      if (pageId) {
        return transformOcrPageResult(
          page,
          pageId,
          page.pageIndex ?? page.pageNumber - 1,
          0,
        );
      }

      const viewportTransform = cloneOcrAffineTransform(page.viewportTransform);
      return {
        ...page,
        ...(viewportTransform ? { viewportTransform } : {}),
        nativeStoredReadingReferences:cloneNativeStoredReadingReferences(page.nativeStoredReadingReferences),
        words: page.words?.map((word) => ({
          ...word,
          bbox: { ...word.bbox },
        })),
        lines: page.lines?.map((line) => ({
          ...line,
          bbox: { ...line.bbox },
          rect: line.rect ? { ...line.rect } : undefined,
          wordIds: [...line.wordIds],
          nativeBaseline: page.geometryProvenance==='pdf-user-space-v2'&&line.source==='native-pdf'?cloneNativeLineBaseline(line.nativeBaseline):undefined,
        })),
        blocks: page.blocks.map((block) => ({
          ...block,
          bbox: block.bbox ? { ...block.bbox } : undefined,
          rect: { ...block.rect },
          lineIds: block.lineIds ? [...block.lineIds] : undefined,
          wordIds: block.wordIds ? [...block.wordIds] : undefined,
          rows: block.rows?.map((row) => ({
            ...row,
            cells: row.cells.map((cell) => ({
              ...cell,
              bbox: { ...cell.bbox },
            })),
          })),
        })) as OcrAnyBlock[],
        diagnostics: page.diagnostics?.map((diagnostic) => ({ ...diagnostic })),
      };
    }),
    diagnostics: document.diagnostics.map((diagnostic) => ({ ...diagnostic })),
    ...(document.coverage ? { coverage: cloneOcrCoverage(document.coverage) } : {}),
  };
}

function cloneOcrCoverage(coverage: OcrDocumentCoverage): OcrDocumentCoverage {
  return {
    ...coverage,
    requestedPageIndexes: [...coverage.requestedPageIndexes],
    requestedPageIds: coverage.requestedPageIds ? [...coverage.requestedPageIds] : undefined,
    outcomes: coverage.outcomes.map((outcome) => ({ ...outcome })),
    counts: { ...coverage.counts },
  };
}

function normalizeOcrDocumentCoverageAnchors(
  coverage: OcrDocumentCoverage,
  graph: PageGraph<PageNode>,
): OcrDocumentCoverage {
  const survivingOutcomes: OcrPageCoverageEntry[] = [];
  let droppedAny = false;

  for (const entry of coverage.outcomes) {
    const anchored = normalizePageIndexAnchor(entry.pageId, entry.pageIndex, graph);
    if (!anchored) {
      droppedAny = true;
      continue;
    }
    survivingOutcomes.push({
      ...entry,
      pageId: anchored.pageId,
      pageIndex: anchored.pageIndex,
      pageNumber: anchored.pageIndex + 1,
    });
  }

  const normalizedReqPairs = coverage.requestedPageIndexes.flatMap((idx, pos) => {
    const recordedId = coverage.requestedPageIds?.[pos] ?? undefined;
    const anchored = normalizePageIndexAnchor(recordedId, idx, graph);
    if (!anchored) {
      droppedAny = true;
      return [];
    }
    return [anchored];
  }).sort((a, b) => a.pageIndex - b.pageIndex);

  const pageSetChanged =
    droppedAny
    || (coverage.scope === 'all' && normalizedReqPairs.length !== graph.pages.length);

  const verified = pageSetChanged ? false : coverage.verified;
  const verificationReason = pageSetChanged
    ? 'page-set-changed'
    : coverage.verificationReason;

  return finalizeCoverageSnapshot(
    {
      ...coverage,
      requestedPageIndexes: normalizedReqPairs.map((pair) => pair.pageIndex),
      requestedPageIds: normalizedReqPairs.map((pair) => pair.pageId),
      verified,
      verificationReason,
      outcomes: survivingOutcomes,
    },
    { terminal: coverage.terminalState !== 'running' },
  );
}

function reanchorOcrCoverageAfterPageGraphChange(
  coverage: OcrDocumentCoverage,
  beforeGraph: PageGraph<PageNode>,
  afterGraph: PageGraph<PageNode>,
  dropped: ReadonlySet<PageId>,
): OcrDocumentCoverage {
  const beforeGraphIds = new Set(beforeGraph.pages.map((page) => page.pageId));
  const afterGraphIds = new Set(afterGraph.pages.map((page) => page.pageId));

  const pageSetChanged =
    dropped.size > 0
    || beforeGraphIds.size !== afterGraphIds.size
    || [...beforeGraphIds].some((id) => !afterGraphIds.has(id))
    || [...afterGraphIds].some((id) => !beforeGraphIds.has(id));

  const survivingOutcomes: OcrPageCoverageEntry[] = [];
  for (const outcome of coverage.outcomes) {
    if (!outcome.pageId || dropped.has(outcome.pageId) || !afterGraphIds.has(outcome.pageId)) {
      continue;
    }
    const nextIndex = pageIndexForOcrPageId(afterGraph, outcome.pageId);
    if (nextIndex === undefined) {
      continue;
    }
    survivingOutcomes.push({
      ...outcome,
      pageIndex: nextIndex,
      pageNumber: nextIndex + 1,
    });
  }

  const reqPairs = coverage.requestedPageIndexes.flatMap((idx, pos) => {
    const reqId = coverage.requestedPageIds?.[pos] ?? pageIdForOcrPageIndex(beforeGraph, idx);
    if (!reqId || dropped.has(reqId) || !afterGraphIds.has(reqId)) {
      return [];
    }
    const nextIndex = pageIndexForOcrPageId(afterGraph, reqId);
    if (nextIndex === undefined) {
      return [];
    }
    return [{ pageId: reqId, pageIndex: nextIndex }];
  }).sort((a, b) => a.pageIndex - b.pageIndex);

  const verified = pageSetChanged ? false : coverage.verified;
  const verificationReason = pageSetChanged
    ? 'page-set-changed'
    : coverage.verificationReason;

  return finalizeCoverageSnapshot(
    {
      ...coverage,
      requestedPageIndexes: reqPairs.map((pair) => pair.pageIndex),
      requestedPageIds: reqPairs.map((pair) => pair.pageId),
      verified,
      verificationReason,
      outcomes: survivingOutcomes,
    },
    { terminal: coverage.terminalState !== 'running' },
  );
}

function normalizeDiagnosticAnchor(
  diagnostic: OcrDiagnostic,
  graph: PageGraph<PageNode>,
): OcrDiagnostic {
  const pageIndex =
    diagnostic.pageId
      ? pageIndexForOcrPageId(graph, diagnostic.pageId)
      : diagnostic.pageIndex;
  if (pageIndex === undefined) return { ...diagnostic };

  const pageId = pageIdForOcrPageIndex(graph, pageIndex);
  return {
    ...diagnostic,
    ...(pageId ? { pageId } : {}),
    pageIndex,
  };
}

function normalizePageIndexAnchor(
  pageId: PageId | undefined,
  pageIndex: number,
  graph: PageGraph<PageNode>,
): { pageId: PageId; pageIndex: number } | null {
  // An explicitly recorded PageId is authoritative. Never silently rebind a
  // stale/removed ID to the different page now occupying the same index.
  if (pageId !== undefined) {
    const resolvedIndex = pageIndexForOcrPageId(graph, pageId);
    return resolvedIndex === undefined
      ? null
      : { pageId, pageIndex: resolvedIndex };
  }

  // Legacy index-only records may be upgraded when no PageId was persisted.
  const resolvedPageId = pageIdForOcrPageIndex(graph, pageIndex);
  return resolvedPageId
    ? { pageId: resolvedPageId, pageIndex }
    : null;
}

function pageIndexesForIds(
  graph: PageGraph<PageNode>,
  pageIds: readonly PageId[],
): number[] {
  return Array.from(new Set(pageIds.flatMap((pageId) => {
    const pageIndex = pageIndexForOcrPageId(graph, pageId);
    return pageIndex === undefined ? [] : [pageIndex];
  }))).sort((a, b) => a - b);
}

function pageNodeById(
  graph: PageGraph<PageNode>,
  pageId: PageId,
): PageNode | null {
  return graph.pages.find((page) => page.pageId === pageId) ?? null;
}

function transformIndependentAnchor<T extends {
  pageId?: PageId;
  pageIndex: number;
}>(
  value: T,
  beforeGraph: PageGraph<PageNode>,
  afterGraph: PageGraph<PageNode>,
  dropped: ReadonlySet<PageId>,
  transform: (
    value: T,
    rotationDelta: number,
    beforePage: PageNode,
    afterPage: PageNode,
  ) => T,
): T[] {
  if (!value.pageId || dropped.has(value.pageId)) return [];
  const beforePage = pageNodeById(beforeGraph, value.pageId);
  const afterPage = pageNodeById(afterGraph, value.pageId);
  if (!beforePage || !afterPage) return [];

  const pageIndex = pageIndexForOcrPageId(afterGraph, value.pageId);
  if (pageIndex === undefined) return [];

  return [{
    ...transform(
      value,
      rotationDeltaDegrees(beforePage.rotation, afterPage.rotation),
      beforePage,
      afterPage,
    ),
    pageIndex,
  }];
}

function effectivePageWidth(page: PageNode): number {
  return page.rotation === 90 || page.rotation === 270
    ? page.height
    : page.width;
}

function effectivePageHeight(page: PageNode): number {
  return page.rotation === 90 || page.rotation === 270
    ? page.width
    : page.height;
}

function rotationDeltaDegrees(
  before: PageRotation,
  after: PageRotation,
): number {
  return normalizeDegrees(after - before);
}

function normalizeDegrees(value: number): number {
  return ((value % 360) + 360) % 360;
}

/**
 * Rotates a bottom-left-origin PDF rectangle clockwise by a page rotation delta.
 */
export function transformRectForRotation(
  rect: PdfRect,
  pageWidth: number,
  pageHeight: number,
  rotationDelta: number,
): PdfRect {
  const angle = normalizeDegrees(rotationDelta);

  if (angle === 90) {
    return {
      x: rect.y,
      y: pageWidth - rect.x - rect.width,
      width: rect.height,
      height: rect.width,
    };
  }

  if (angle === 180) {
    return {
      x: pageWidth - rect.x - rect.width,
      y: pageHeight - rect.y - rect.height,
      width: rect.width,
      height: rect.height,
    };
  }

  if (angle === 270) {
    return {
      x: pageHeight - rect.y - rect.height,
      y: rect.x,
      width: rect.height,
      height: rect.width,
    };
  }

  return { ...rect };
}
