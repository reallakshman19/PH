import type { OcrRegion } from '../ocrRegionModel';
import { canonicalNumericRead, type NumericReview } from './numericRead';

export type NumericQueueDecision = Readonly<{ value: string; source: 'tesseract' | 'second-opinion' | 'manual' }>;

export type NumericSourceAnchor = Readonly<{
  key: string;
  pageIndex: number;
  regionId: string;
}>;

export type NumericQueueEntry = Readonly<{
  anchor: NumericSourceAnchor;
  bytes: Uint8Array;
  review: NumericReview;
  decision?: NumericQueueDecision;
}>;

const MAX_ENTRIES = 32;
const MAX_BYTES = 16_000_000;

export function numericSourceAnchor(region: OcrRegion, pageId: string): NumericSourceAnchor {
  const { x, y, width, height } = region.bbox;
  return {
    key: JSON.stringify([region.id, region.documentFingerprint, pageId, region.pageId, region.pageIndex,
      region.geometryProvenance, region.mode, region.exportMark, x, y, width, height]),
    pageIndex: region.pageIndex,
    regionId: region.id,
  };
}

export function matchesRegionSource(entry: NumericQueueEntry, region: OcrRegion, pageId?: string): boolean {
  return Boolean(pageId && numericSourceAnchor(region, pageId).key === entry.anchor.key);
}

export function addNumericQueueEntry(
  entries: readonly NumericQueueEntry[],
  entry: NumericQueueEntry,
): readonly NumericQueueEntry[] {
  if (entries.some((old) => old.anchor.key === entry.anchor.key)) return entries;
  if (entries.length >= MAX_ENTRIES || entries.reduce((count, item) => count + item.bytes.byteLength,
    entry.bytes.byteLength) > MAX_BYTES) return entries;
  return [...entries, { ...entry, bytes: entry.bytes.slice() }];
}

export function recordNumericQueueDecision(
  entries: readonly NumericQueueEntry[],
  key: string,
  source: NumericQueueDecision['source'],
  manualValue: string = '',
): readonly NumericQueueEntry[] {
  return entries.map((entry) => {
    if (entry.anchor.key !== key || entry.decision) return entry;
    const read = source === 'manual' ? manualValue.trim()
      : source === 'tesseract' ? entry.review.tesseract
        : entry.review.outcome === 'additional' ? entry.review.alternative : undefined;
    if (read === undefined || !canonicalNumericRead(read)) return entry;
    // Keep exactly what the person saw or typed, including unit notation.
    return { ...entry, decision: { value: read, source } };
  });
}

export function nextPendingNumericEntry(entries: readonly NumericQueueEntry[], from?: string, skipFrom = false) {
  const i = entries.findIndex((entry) => entry.anchor.key === from);
  return [...entries.slice(i + 1), ...entries.slice(0, i + 1)].find((entry) => !entry.decision && (!skipFrom || entry.anchor.key !== from));
}
