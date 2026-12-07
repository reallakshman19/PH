import type { PageId } from '../pages/types';
import type {
  OcrAnyBlock,
  OcrDocumentCoverage,
  OcrDocumentCoverageCounts,
  OcrDocumentResult,
  OcrPageCoverageEntry,
  OcrPageResult,
  OcrRunScope,
  OcrTableBlock,
} from './types';

export interface CreateInitialOcrCoverageInput {
  documentFingerprint: string;
  revisionId?: string | null;
  scope?: OcrRunScope;
  requestedPageIndexes: readonly number[];
  requestedPageIds?: ReadonlyArray<PageId | null | undefined>;
}

export interface EffectiveOcrCoverageSummary {
  hasResult: boolean;
  hasCoverageMetadata: boolean;
  verified: boolean;
  verificationReason: 'verified' | 'page-set-changed' | 'legacy-predates-coverage';
  scope: OcrRunScope;
  counts: OcrDocumentCoverageCounts;
  incompletePageIndexes: number[];
  affectedPageNumbers: number[];
  hasUsableOutput: boolean;
  allRequestedCompleted: boolean;
  downloadMode: 'disabled' | 'complete' | 'partial';
}

export function hasUsableOcrPageText(
  page: OcrPageResult | null | undefined,
): boolean {
  if (!page) {
    return false;
  }

  if (page.unlocatedText?.some((text) => typeof text === 'string' && text.trim())) return true;

  if (page.words?.some((word) => word.text.trim().length > 0)) {
    return true;
  }

  if (page.lines?.some((line) => line.text.trim().length > 0)) {
    return true;
  }

  return page.blocks.some((block) => blockHasUsableText(block));
}

function blockHasUsableText(block: OcrAnyBlock): boolean {
  if (typeof block.text === 'string' && block.text.trim().length > 0) {
    return true;
  }
  if (typeof block.latex === 'string' && block.latex.trim().length > 0) {
    return true;
  }
  if (block.type === 'table') {
    const table = block as OcrTableBlock;
    return table.rows.some((row) =>
      row.cells.some((cell) => cell.text.trim().length > 0),
    );
  }
  return false;
}

export function isKnownBlankOcrPage(
  page: OcrPageResult | null | undefined,
): boolean {
  if (!page) {
    return false;
  }
  if (page.isBlankPage === true) {
    return true;
  }
  return Boolean(
    page.diagnostics?.some((diagnostic) => diagnostic.code === 'PAGE_KNOWN_BLANK'),
  );
}

export function isNativeTextOcrPage(
  page: OcrPageResult | null | undefined,
): boolean {
  if (!page) {
    return false;
  }
  if (page.pageType === 'bornDigital' && hasUsableOcrPageText(page)) {
    return true;
  }
  return Boolean(
    page.diagnostics?.some((diagnostic) => diagnostic.code === 'PAGE_SKIPPED_BORN_DIGITAL')
    && hasUsableOcrPageText(page),
  );
}

export function classifyOcrPageCoverageOutcome(input: {
  pageIndex: number;
  pageId?: PageId;
  page?: OcrPageResult | null;
  knownBlank?: boolean;
  timedOut?: boolean;
  cancelled?: boolean;
  failedMessage?: string;
  previousAttempts?: number;
}): OcrPageCoverageEntry {
  const attempts = (input.previousAttempts ?? 0) + 1;
  const pageNumber = input.pageIndex + 1;
  const pageId = input.page?.pageId ?? input.pageId;

  if (input.cancelled) {
    return {
      ...(pageId ? { pageId } : {}),
      pageIndex: input.pageIndex,
      pageNumber,
      status: 'cancelled',
      sourceKind: 'none',
      usableOutput: false,
      errorMessage: input.failedMessage ?? 'OCR run cancelled before page completed.',
      attempts,
    };
  }

  if (input.timedOut) {
    return {
      ...(pageId ? { pageId } : {}),
      pageIndex: input.pageIndex,
      pageNumber,
      status: 'timed-out',
      sourceKind: 'none',
      usableOutput: false,
      errorMessage: input.failedMessage ?? 'OCR batch timed out before page completed.',
      attempts,
    };
  }

  if (input.knownBlank || isKnownBlankOcrPage(input.page)) {
    return {
      ...(pageId ? { pageId } : {}),
      pageIndex: input.pageIndex,
      pageNumber,
      status: 'blank',
      sourceKind: 'blank-page',
      usableOutput: true,
      attempts,
    };
  }

  if (isNativeTextOcrPage(input.page)) {
    return {
      ...(pageId ? { pageId } : {}),
      pageIndex: input.pageIndex,
      pageNumber,
      status: 'completed',
      sourceKind: 'native-text',
      usableOutput: true,
      attempts,
    };
  }

  if (input.page?.diagnostics?.some((item) => item.code === 'OCR_MIXED_SCAN_INCOMPLETE')) {
    return {
      ...(pageId ? { pageId } : {}),
      pageIndex: input.pageIndex,
      pageNumber,
      status: 'failed',
      sourceKind: 'ocr',
      usableOutput: hasUsableOcrPageText(input.page),
      errorMessage: 'Image OCR is incomplete; original PDF text was retained.',
      attempts,
    };
  }

  if (input.page?.unlocatedText?.some((text) => typeof text === 'string' && text.trim())) {
    return {
      ...(pageId ? { pageId } : {}), pageIndex: input.pageIndex, pageNumber,
      status: 'failed', sourceKind: 'ocr', usableOutput: true, attempts,
      errorMessage: 'Some OCR text has no measured position; available for text export and review.',
    };
  }

  if (input.page && input.page.status !== 'failed') {
    if (hasUsableOcrPageText(input.page)) {
      return {
        ...(pageId ? { pageId } : {}),
        pageIndex: input.pageIndex,
        pageNumber,
        status: 'completed',
        sourceKind: 'ocr',
        usableOutput: true,
        attempts,
      };
    }

    return {
      ...(pageId ? { pageId } : {}),
      pageIndex: input.pageIndex,
      pageNumber,
      status: 'failed',
      sourceKind: 'ocr',
      usableOutput: false,
      errorMessage:
        input.failedMessage
        ?? 'OCR returned empty text for page with unknown content.',
      attempts,
    };
  }

  const pageDiagnosticError = input.page?.diagnostics?.find(
    (diagnostic) => diagnostic.level === 'error',
  )?.message;

  return {
    ...(pageId ? { pageId } : {}),
    pageIndex: input.pageIndex,
    pageNumber,
    status: 'failed',
    sourceKind: input.page ? 'ocr' : 'none',
    usableOutput: false,
    errorMessage:
      input.failedMessage
      ?? pageDiagnosticError
      ?? 'OCR failed before producing usable page output.',
    attempts,
  };
}

export function createInitialOcrDocumentCoverage(
  input: CreateInitialOcrCoverageInput,
): OcrDocumentCoverage {
  const uniquePairs = new Map<number, PageId | null>();
  input.requestedPageIndexes.forEach((rawIndex, pos) => {
    if (!Number.isInteger(rawIndex) || rawIndex < 0) {
      return;
    }
    if (!uniquePairs.has(rawIndex)) {
      uniquePairs.set(rawIndex, input.requestedPageIds?.[pos] ?? null);
    }
  });

  const sortedIndexes = [...uniquePairs.keys()].sort((a, b) => a - b);
  const requestedPageIds = sortedIndexes.map((idx) => uniquePairs.get(idx) ?? null);
  const outcomes: OcrPageCoverageEntry[] = sortedIndexes.map((pageIndex) => {
    const pageId = uniquePairs.get(pageIndex);
    return {
      ...(pageId ? { pageId } : {}),
      pageIndex,
      pageNumber: pageIndex + 1,
      status: 'pending',
      sourceKind: 'none',
      usableOutput: false,
    };
  });

  return finalizeCoverageSnapshot({
    schemaVersion: 1,
    documentFingerprint: input.documentFingerprint,
    revisionId: input.revisionId ?? null,
    scope: input.scope ?? 'all',
    requestedPageIndexes: sortedIndexes,
    requestedPageIds,
    verified: true,
    verificationReason: 'verified',
    outcomes,
  }, { terminal: false });
}

export function prepareOcrSubsetReread(input: {
  result: OcrDocumentResult | null;
  documentFingerprint: string;
  revisionId: string | null;
  engineId: string;
  totalPages: number;
  pageIndexes: readonly number[];
  pageIdsByIndex: ReadonlyArray<PageId | null | undefined>;
}): OcrDocumentResult | null {
  const { result, documentFingerprint, revisionId, engineId, totalPages, pageIndexes } = input;
  const previous = result?.coverage;
  if (
    !result || !previous?.verified || !revisionId || previous.revisionId !== revisionId
    || previous.terminalState === 'running'
    || result.documentFingerprint !== documentFingerprint || previous.documentFingerprint !== documentFingerprint
    || result.engineId !== engineId || pageIndexes.length >= totalPages
  ) {
    return null;
  }

  const targets = new Set(pageIndexes);
  const priorIndexes = new Set(previous.requestedPageIndexes);
  const outcomesByIndex = new Map(previous.outcomes.filter(({ pageIndex }) =>
    pageIndex >= 0 && pageIndex < totalPages && priorIndexes.has(pageIndex)
  ).map((outcome) => [outcome.pageIndex, outcome]));
  const untouched = [...outcomesByIndex.keys()].filter((pageIndex) => !targets.has(pageIndex));
  if (untouched.length === 0) {
    return null;
  }

  const requestedPageIndexes = [...untouched, ...pageIndexes];
  const initial = createInitialOcrDocumentCoverage({
    documentFingerprint,
    revisionId,
    scope: requestedPageIndexes.length === totalPages ? 'all' : 'selected',
    requestedPageIndexes,
    requestedPageIds: requestedPageIndexes.map((index) =>
      input.pageIdsByIndex[index] ?? outcomesByIndex.get(index)?.pageId ?? null),
  });
  const coverage = finalizeCoverageSnapshot({
    ...initial,
    outcomes: initial.outcomes.map((outcome) => {
      const prior = outcomesByIndex.get(outcome.pageIndex);
      if (!prior) return outcome;
      if (!targets.has(outcome.pageIndex)) return prior;
      return { ...outcome, attempts: prior.attempts };
    }),
  });
  const untouchedIndexes = new Set(untouched);

  return {
    ...result,
    coverage,
    pages: result.pages.filter((page) => untouchedIndexes.has(page.pageIndex ?? page.pageNumber - 1)),
    diagnostics: result.diagnostics.filter(({ pageIndex }) => pageIndex === undefined || !targets.has(pageIndex)),
  };
}

export function applyOutcomesToOcrDocumentCoverage(
  coverage: OcrDocumentCoverage,
  updates: readonly OcrPageCoverageEntry[],
  options: { terminal?: boolean; runCancelled?: boolean } = {},
): OcrDocumentCoverage {
  const byPageId = new Map<PageId, OcrPageCoverageEntry>();
  const byPageIndex = new Map<number, OcrPageCoverageEntry>();

  for (const existing of coverage.outcomes) {
    if (existing.pageId) {
      byPageId.set(existing.pageId, { ...existing });
    }
    byPageIndex.set(existing.pageIndex, { ...existing });
  }

  for (const update of updates) {
    const targetIndex =
      update.pageId && byPageId.has(update.pageId)
        ? byPageId.get(update.pageId)!.pageIndex
        : update.pageIndex;
    const prev =
      (update.pageId ? byPageId.get(update.pageId) : undefined)
      ?? byPageIndex.get(targetIndex);
    const mergedEntry: OcrPageCoverageEntry = {
      ...update,
      pageId: update.pageId ?? prev?.pageId,
      pageIndex: targetIndex,
      pageNumber: targetIndex + 1,
      attempts: Math.max(update.attempts ?? 1, (prev?.attempts ?? 0) + (update.status === 'pending' ? 0 : 1)),
    };
    if (mergedEntry.pageId) {
      byPageId.set(mergedEntry.pageId, mergedEntry);
    }
    byPageIndex.set(targetIndex, mergedEntry);
  }

  const outcomes = coverage.requestedPageIndexes.map((pageIndex, pos) => {
    const reqPageId = coverage.requestedPageIds?.[pos] ?? null;
    const entry =
      (reqPageId ? byPageId.get(reqPageId) : undefined)
      ?? byPageIndex.get(pageIndex)
      ?? {
        ...(reqPageId ? { pageId: reqPageId } : {}),
        pageIndex,
        pageNumber: pageIndex + 1,
        status: 'pending' as const,
        sourceKind: 'none' as const,
        usableOutput: false,
      };

    if (options.runCancelled && entry.status === 'pending') {
      return {
        ...entry,
        status: 'cancelled' as const,
        sourceKind: 'none' as const,
        usableOutput: false,
        errorMessage: entry.errorMessage ?? 'OCR run cancelled before page started.',
      };
    }

    if (options.terminal && entry.status === 'pending') {
      return {
        ...entry,
        status: 'failed' as const,
        sourceKind: 'none' as const,
        usableOutput: false,
        errorMessage: entry.errorMessage ?? 'OCR page did not settle.',
      };
    }

    return entry;
  });

  return finalizeCoverageSnapshot(
    {
      ...coverage,
      outcomes,
    },
    { terminal: Boolean(options.terminal) },
  );
}

export function finalizeCoverageSnapshot(
  base: Omit<OcrDocumentCoverage, 'counts' | 'terminalState'>,
  options: { terminal?: boolean } = {},
): OcrDocumentCoverage {
  const outcomes = [...base.outcomes]
    .map((entry) => ({
      ...entry,
      pageNumber: entry.pageIndex + 1,
    }))
    .sort((a, b) => a.pageIndex - b.pageIndex);

  const requested = base.requestedPageIndexes.length > 0
    ? base.requestedPageIndexes.length
    : outcomes.length;
  const completed = outcomes.filter((o) => o.status === 'completed').length;
  const blank = outcomes.filter((o) => o.status === 'blank').length;
  const failed = outcomes.filter((o) => o.status === 'failed').length;
  const timedOut = outcomes.filter((o) => o.status === 'timed-out').length;
  const cancelled = outcomes.filter((o) => o.status === 'cancelled').length;
  const pending = outcomes.filter((o) => o.status === 'pending').length;
  const incomplete = failed + timedOut + cancelled + pending;
  const usable = outcomes.filter((o) => o.usableOutput).length;

  let terminalState: OcrDocumentCoverage['terminalState'] = 'running';
  if (options.terminal || pending === 0) {
    if (requested > 0 && incomplete === 0) {
      terminalState = 'completed';
    } else if (usable > 0) {
      terminalState = 'partial';
    } else if (cancelled > 0) {
      terminalState = 'cancelled';
    } else {
      terminalState = 'failed';
    }
  }

  return {
    ...base,
    outcomes,
    counts: {
      requested,
      completed,
      blank,
      failed,
      timedOut,
      cancelled,
      pending,
      incomplete,
      usable,
    },
    terminalState,
  };
}

export function getIncompletePageIndexesFromCoverage(
  coverage: OcrDocumentCoverage | null | undefined,
): number[] {
  if (!coverage) {
    return [];
  }

  return coverage.outcomes
    .filter((entry) => entry.status !== 'completed' && entry.status !== 'blank')
    .map((entry) => entry.pageIndex)
    .sort((a, b) => a - b);
}

export function mergeOcrPageResultsByIdentity(input: {
  existingPages: readonly OcrPageResult[];
  incomingPages: readonly OcrPageResult[];
}): OcrPageResult[] {
  const merged: OcrPageResult[] = [];
  const indexByPageId = new Map<PageId, number>();
  const indexByPageIndex = new Map<number, number>();

  const upsert = (page: OcrPageResult) => {
    const resolvedIndex = page.pageIndex ?? (page.pageNumber - 1);
    const normalizedPage: OcrPageResult = {
      ...page,
      pageIndex: resolvedIndex,
      pageNumber: resolvedIndex + 1,
    };

    let existingPos: number | undefined;
    if (normalizedPage.pageId && indexByPageId.has(normalizedPage.pageId)) {
      existingPos = indexByPageId.get(normalizedPage.pageId);
    } else if (indexByPageIndex.has(resolvedIndex)) {
      existingPos = indexByPageIndex.get(resolvedIndex);
    }

    if (existingPos !== undefined) {
      const current = merged[existingPos];
      // Do not overwrite usable settled pages with an empty placeholder unless incoming is usable or blank.
      if (
        hasUsableOcrPageText(current)
        && !hasUsableOcrPageText(normalizedPage)
        && !isKnownBlankOcrPage(normalizedPage)
        && normalizedPage.status !== 'failed'
      ) {
        return;
      }
      merged[existingPos] = normalizedPage;
      if (normalizedPage.pageId) {
        indexByPageId.set(normalizedPage.pageId, existingPos);
      }
      indexByPageIndex.set(resolvedIndex, existingPos);
      return;
    }

    const nextPos = merged.length;
    merged.push(normalizedPage);
    if (normalizedPage.pageId) {
      indexByPageId.set(normalizedPage.pageId, nextPos);
    }
    indexByPageIndex.set(resolvedIndex, nextPos);
  };

  input.existingPages.forEach(upsert);
  input.incomingPages.forEach(upsert);

  return merged.sort(
    (a, b) => (a.pageIndex ?? (a.pageNumber - 1)) - (b.pageIndex ?? (b.pageNumber - 1)),
  );
}

export function createLegacyUnverifiedCoverage(
  result: OcrDocumentResult,
): OcrDocumentCoverage {
  const outcomes: OcrPageCoverageEntry[] = (result.pages ?? []).map((page) => {
    const pageIndex = page.pageIndex ?? (page.pageNumber - 1);
    return classifyOcrPageCoverageOutcome({
      pageIndex,
      pageId: page.pageId,
      page,
      knownBlank: isKnownBlankOcrPage(page),
      previousAttempts: 0,
    });
  });

  const sortedOutcomes = outcomes.sort((a, b) => a.pageIndex - b.pageIndex);
  const requestedPageIndexes = sortedOutcomes.map((o) => o.pageIndex);
  const requestedPageIds = sortedOutcomes.map((o) => o.pageId ?? null);

  return finalizeCoverageSnapshot(
    {
      schemaVersion: 1,
      documentFingerprint: result.documentFingerprint,
      revisionId: null,
      scope: 'all',
      requestedPageIndexes,
      requestedPageIds,
      verified: false,
      verificationReason: 'legacy-predates-coverage',
      outcomes: sortedOutcomes,
    },
    { terminal: true },
  );
}

export function resolveEffectiveOcrCoverage(
  result: OcrDocumentResult | null | undefined,
  options: { isRunning?: boolean } = {},
): EffectiveOcrCoverageSummary {
  if (!result) {
    return {
      hasResult: false,
      hasCoverageMetadata: false,
      verified: false,
      verificationReason: 'legacy-predates-coverage',
      scope: 'all',
      counts: {
        requested: 0,
        completed: 0,
        blank: 0,
        failed: 0,
        timedOut: 0,
        cancelled: 0,
        pending: 0,
        incomplete: 0,
        usable: 0,
      },
      incompletePageIndexes: [],
      affectedPageNumbers: [],
      hasUsableOutput: false,
      allRequestedCompleted: false,
      downloadMode: 'disabled',
    };
  }

  const isRunning = Boolean(options.isRunning);
  if (result.coverage) {
    const cov = result.coverage;
    const incompletePageIndexes = getIncompletePageIndexesFromCoverage(cov);
    const affectedPageNumbers = incompletePageIndexes.map((idx) => idx + 1);
    const hasUsableOutput = cov.counts.usable > 0;
    const allRequestedCompleted =
      cov.counts.requested > 0
      && cov.counts.incomplete === 0
      && cov.counts.completed + cov.counts.blank === cov.counts.requested;
    const verificationReason = cov.verificationReason ?? (cov.verified ? 'verified' : 'page-set-changed');

    let downloadMode: 'disabled' | 'complete' | 'partial' = 'disabled';
    if (!isRunning && hasUsableOutput) {
      downloadMode =
        allRequestedCompleted && cov.verified
          ? 'complete'
          : 'partial';
    }

    return {
      hasResult: true,
      hasCoverageMetadata: true,
      verified: cov.verified,
      verificationReason,
      scope: cov.scope,
      counts: cov.counts,
      incompletePageIndexes,
      affectedPageNumbers,
      hasUsableOutput,
      allRequestedCompleted,
      downloadMode,
    };
  }

  // Fallback for direct in-memory OCR results lacking coverage metadata (non-restored legacy shape)
  const pages = result.pages ?? [];
  const outcomes = pages.map((page) => {
    const pageIndex = page.pageIndex ?? (page.pageNumber - 1);
    return classifyOcrPageCoverageOutcome({
      pageIndex,
      pageId: page.pageId,
      page,
      knownBlank: isKnownBlankOcrPage(page),
      previousAttempts: 0,
    });
  });

  const usable = outcomes.filter((o) => o.usableOutput).length;
  const incompleteOutcomes = outcomes.filter(
    (o) => o.status !== 'completed' && o.status !== 'blank',
  );
  const completed = outcomes.filter((o) => o.status === 'completed').length;
  const blank = outcomes.filter((o) => o.status === 'blank').length;
  const failed = outcomes.filter((o) => o.status === 'failed').length;
  const allRequestedCompleted = outcomes.length > 0 && incompleteOutcomes.length === 0;

  let downloadMode: 'disabled' | 'complete' | 'partial' = 'disabled';
  if (!isRunning && usable > 0) {
    downloadMode = allRequestedCompleted ? 'complete' : 'partial';
  }

  return {
    hasResult: true,
    hasCoverageMetadata: false,
    verified: allRequestedCompleted,
    verificationReason: 'verified',
    scope: 'all',
    counts: {
      requested: outcomes.length,
      completed,
      blank,
      failed,
      timedOut: 0,
      cancelled: 0,
      pending: 0,
      incomplete: incompleteOutcomes.length,
      usable,
    },
    incompletePageIndexes: incompleteOutcomes.map((o) => o.pageIndex),
    affectedPageNumbers: incompleteOutcomes.map((o) => o.pageIndex + 1),
    hasUsableOutput: usable > 0,
    allRequestedCompleted,
    downloadMode,
  };
}
