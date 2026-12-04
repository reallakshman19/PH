import type {
  BatchFindReplaceOptions,
  BatchFindReplaceScanResult,
  FindReplaceMatch,
} from './batchFindReplaceTypes';
import type { ExistingTextSpan } from './types';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { buildExistingTextPageInspection } from './model';
import { evaluateExistingTextUiCapability } from '@/adapters/pdf-text/PdfLibExistingTextUiEvaluation';
import {
  throwIfAborted,
  raceWithAbort,
} from '@/core/cancellation/operationCancellation';

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findMatchesInSpan(
  span: ExistingTextSpan,
  options: BatchFindReplaceOptions,
): FindReplaceMatch[] {
  const query = options.query;
  if (!query || query.length === 0) return [];

  const text = span.text;
  const matches: FindReplaceMatch[] = [];

  let regex: RegExp;
  try {
    let pattern = options.useRegex ? query : escapeRegex(query);
    if (options.matchWholeWord) {
      pattern = `\\b(?:${pattern})\\b`;
    }
    const flags = options.caseSensitive ? 'g' : 'gi';
    regex = new RegExp(pattern, flags);
  } catch {
    // Invalid regex
    return [];
  }

  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const startIndex = match.index;
    const matchedText = match[0];
    const endIndex = startIndex + matchedText.length;

    if (matchedText.length === 0) {
      regex.lastIndex++;
      continue;
    }

    const replacementSpanText =
      text.slice(0, startIndex) + options.replacement + text.slice(endIndex);

    matches.push({
      matchId: `${span.id}-m${startIndex}`,
      pageIndex: span.pageIndex,
      pageId: span.pageId,
      span,
      matchStartIndex: startIndex,
      matchEndIndex: endIndex,
      originalSpanText: text,
      replacementSpanText,
      matchedSubstring: matchedText,
      selected: true,
    });
  }

  return matches;
}

/** Combine selected non-overlapping matches into one source-object edit. */
export function groupSelectedFindReplaceMatches(matches: readonly FindReplaceMatch[]) {
  const groups = new Map<string, FindReplaceMatch[]>();
  for (const match of matches) if (match.selected) {
    const key = `${match.span.revisionId}:${match.pageId}:${match.span.id}`;
    const group = groups.get(key) ?? []; group.push(match); groups.set(key, group);
  }
  return [...groups.values()].map(group => {
    const first = group[0];
    let text = first.originalSpanText;
    let end = text.length;
    for (const m of [...group].sort((a,b) => b.matchStartIndex-a.matchStartIndex)) {
      if (!Number.isInteger(m.matchStartIndex) || !Number.isInteger(m.matchEndIndex) ||
          m.matchStartIndex < 0 || m.matchStartIndex >= m.matchEndIndex || m.matchEndIndex > end ||
          m.originalSpanText !== first.originalSpanText || m.originalSpanText !== m.span.text ||
          m.originalSpanText.slice(m.matchStartIndex, m.matchEndIndex) !== m.matchedSubstring) {
        throw new Error('Overlapping or stale search matches. Search again before replacing text.');
      }
      const suffix = m.originalSpanText.length-m.matchEndIndex;
      const replacement = m.replacementSpanText.slice(m.matchStartIndex, m.replacementSpanText.length-suffix);
      text = text.slice(0,m.matchStartIndex)+replacement+text.slice(m.matchEndIndex);
      end = m.matchStartIndex;
    }
    return { occurrenceCount: group.length, pageId: first.pageId, pageIndex: first.pageIndex, span: first.span, replacementText: text,
      capability: group.length === 1 ? first.capability : undefined };
  });
}

export async function scanDocumentForFindReplaceMatches(
  pdfBytes: Uint8Array,
  documentKey: string,
  pageGraph: { pages: ReadonlyArray<{ pageId: string; currentIndex: number }> },
  options: BatchFindReplaceOptions,
  evaluateCapabilities: boolean = false,
  signal?: AbortSignal,
): Promise<BatchFindReplaceScanResult> {
  throwIfAborted(signal, 'scan document for find-and-replace');

  const matchesByPage: Record<number, FindReplaceMatch[]> = {};
  const allMatches: FindReplaceMatch[] = [];

  const targetPages = options.pageIndices && options.pageIndices.length > 0
    ? pageGraph.pages.filter((p) => options.pageIndices!.includes(p.currentIndex))
    : pageGraph.pages;

  const lease = await raceWithAbort(
    PdfRendererAdapter.acquireDocument(pdfBytes),
    signal,
    'acquire document for find-and-replace scan',
  );

  try {
    for (const pageNode of targetPages) {
      throwIfAborted(signal, 'scan page for find-and-replace');

      const pageNumber = pageNode.currentIndex + 1;
      const pdfPage = await raceWithAbort(
        lease.doc.getPage(pageNumber),
        signal,
        `load page ${pageNumber} for find-and-replace`,
      );

      try {
        const items = await raceWithAbort(
          PdfRendererAdapter.getPageExistingTextSourceItems(pdfPage),
          signal,
          `get page ${pageNumber} text items`,
        );

        const inspection = buildExistingTextPageInspection(
          {
            revisionId: documentKey,
            pageId: pageNode.pageId,
            pageIndex: pageNode.currentIndex,
          },
          items,
        );

        const pageMatches: FindReplaceMatch[] = [];

        for (const span of inspection.spans) {
          if (!span.text.trim()) continue;

          const spanMatches = findMatchesInSpan(span, options);
          for (const match of spanMatches) {
            if (evaluateCapabilities) {
              try {
                const capability = await evaluateExistingTextUiCapability({
                  pdfBytes,
                  currentRevisionId: documentKey,
                  span,
                  replacementText: match.replacementSpanText,
                  signal,
                });
                match.capability = capability;
              } catch {
                // Ignore capability eval error in scan
              }
            }
            pageMatches.push(match);
            allMatches.push(match);
          }
        }

        if (pageMatches.length > 0) {
          matchesByPage[pageNode.currentIndex] = pageMatches;
        }
      } finally {
        pdfPage.cleanup();
      }
    }
  } finally {
    await lease.release();
  }

  return {
    query: options.query,
    replacement: options.replacement,
    totalMatches: allMatches.length,
    matchesByPage,
    allMatches,
  };
}

/** A retained draft can outlive a revision or a page reorder. Never reuse its
 * old sourceIndex, or guess between overlapping instances with the same text. */
export async function resolveRetainedFindReplaceSpan(
  pdfBytes: Uint8Array,
  revisionId: string,
  page: { pageId: string; currentIndex: number },
  previous: ExistingTextSpan,
): Promise<ExistingTextSpan> {
  const result = await scanDocumentForFindReplaceMatches(pdfBytes, revisionId, { pages: [page] }, {
    query: previous.text, replacement: '', caseSensitive: true,
  });
  const candidates = result.allMatches.map(item => item.span).filter(span =>
    span.text === previous.text && span.transform.every((value, i) => Math.abs(value - previous.transform[i]) <= 0.05));
  if (candidates.length !== 1) {
    throw new Error('The original text no longer has a unique match at that position. The draft was kept.');
  }
  return candidates[0];
}
