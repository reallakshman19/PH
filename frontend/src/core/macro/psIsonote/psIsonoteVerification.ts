import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import {
  parseVersionedPsIsonoteMarkers,
  psIsonoteMarkerSubject,
  readIsoNoteContentSpans,
  normalizePsIsonoteMarkerText,
  versionedMarkerForOccurrence,
  type PsIsonoteMarkerIdentity,
} from './psIsonoteIdentity';

export type PsIsonoteVerificationDiagnosticCode =
  | 'PS_ISONOTE_OUTPUT_OPEN_FAILED'
  | 'PS_ISONOTE_OUTPUT_PAGE_COUNT_MISMATCH'
  | 'PS_ISONOTE_OUTPUT_HASH_MISMATCH'
  | 'PS_ISONOTE_MARKER_MISSING'
  | 'PS_ISONOTE_MARKER_DUPLICATE'
  | 'PS_ISONOTE_CALLOUT_TEXT_MISSING';

export interface PsIsonoteExpectedMarker extends PsIsonoteMarkerIdentity {
  pageNumber: number;
  /** Optional independent PDF text-layer witness; not a pixel or geometry certificate. */
  visibleNoteText?: string;
}

export type PsIsonoteMarkerVerificationStatus = 'verified' | 'missing' | 'duplicate' | 'missing-callout';

export interface PsIsonoteMarkerVerification extends PsIsonoteExpectedMarker {
  foundCount: number;
  status: PsIsonoteMarkerVerificationStatus;
}

export interface PsIsonoteVerificationDiagnostic {
  code: PsIsonoteVerificationDiagnosticCode;
  severity: 'error';
  message: string;
  psNo?: string;
  pageNumber?: number;
  occurrenceId?: string;
}

export interface PsIsonoteVerificationResult {
  verified: boolean;
  outputSha256: string;
  outputDocumentKey: string | null;
  outputDocumentKeyMatchesHash: boolean;
  expectedPageCount: number;
  actualPageCount: number | null;
  expectedMarkerCount: number;
  verifiedMarkerCount: number;
  markerResults: PsIsonoteMarkerVerification[];
  diagnostics: PsIsonoteVerificationDiagnostic[];
}

export interface VerifyPsIsonoteOutputOptions {
  outputBytes: Uint8Array;
  outputDocumentKey: string | null;
  expectedPageCount: number;
  expectedMarkers: readonly PsIsonoteExpectedMarker[];
  /** Batch output must witness the note between this callout's two sentinels. */
  requirePairedNote?: boolean;
  signal?: AbortSignal;
}

function markerKey(marker: PsIsonoteMarkerIdentity): string {
  const subject = psIsonoteMarkerSubject(marker.psNo);
  return `${subject}|${marker.mappingHash}|${marker.occurrenceId}`;
}

// Text may be split across multiple PDF.js items. Compare the expected visible
// note against the reopened PDF text independently of the hidden marker.
function normalizeVisibleText(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function markerDiagnostic(
  marker: PsIsonoteExpectedMarker,
  code: 'PS_ISONOTE_MARKER_MISSING' | 'PS_ISONOTE_MARKER_DUPLICATE',
  foundCount: number,
): PsIsonoteVerificationDiagnostic {
  return {
    code,
    severity: 'error',
    psNo: marker.psNo,
    pageNumber: marker.pageNumber,
    occurrenceId: marker.occurrenceId,
    message: code === 'PS_ISONOTE_MARKER_MISSING'
      ? `${marker.psNo} marker was not found on output page ${marker.pageNumber}.`
      : `${marker.psNo} marker appeared ${foundCount} times on output page ${marker.pageNumber}; exactly one was expected.`,
  };
}

export async function verifyPsIsonoteOutput(
  options: VerifyPsIsonoteOutputOptions,
): Promise<PsIsonoteVerificationResult> {
  throwIfAborted(options.signal, 'verify ISO Note candidate');
  const outputSha256 = await FileAdapter.hashBytes(options.outputBytes);
  const outputDocumentKeyMatchesHash = options.outputDocumentKey === null ||
    options.outputDocumentKey === outputSha256;
  const diagnostics: PsIsonoteVerificationDiagnostic[] = [];
  const markerResults: PsIsonoteMarkerVerification[] = [];

  if (!outputDocumentKeyMatchesHash) {
    diagnostics.push({
      code: 'PS_ISONOTE_OUTPUT_HASH_MISMATCH',
      severity: 'error',
      message: `The active output document key does not match the output PDF SHA-256 (${outputSha256}).`,
    });
  }

  let actualPageCount: number | null = null;
  const markersByPage = new Map<number, Map<string, number>>();
  const visibleTextByPage = new Map<number, string>();
  const calloutTextByPage = new Map<number, Map<string, { raw: string; text: string }>>();

  try {
    const lease = await PdfRendererAdapter.acquireDocument(options.outputBytes);
    try {
      const doc = lease.doc;
      const reopenedPageCount = doc.numPages;
      actualPageCount = reopenedPageCount;

      if (reopenedPageCount !== options.expectedPageCount) {
        diagnostics.push({
          code: 'PS_ISONOTE_OUTPUT_PAGE_COUNT_MISMATCH',
          severity: 'error',
          message: `Output page count is ${reopenedPageCount}; expected ${options.expectedPageCount}.`,
        });
      }

      const pagesToRead = Array.from(new Set(options.expectedMarkers.map((marker) => marker.pageNumber)))
        .filter((pageNumber) => pageNumber >= 1 && pageNumber <= reopenedPageCount)
        .sort((left, right) => left - right);

      for (const pageNumber of pagesToRead) {
        throwIfAborted(options.signal, 'verify ISO Note page');
        const page = await doc.getPage(pageNumber);
        try {
          const items = await PdfRendererAdapter.getPageTextItems(page, 1, options.signal, { strict: true });
          const pageText = items.map((item) => item.text).join(' ');
          visibleTextByPage.set(pageNumber, normalizeVisibleText(pageText));
          const counts = new Map<string, number>();
          for (const marker of parseVersionedPsIsonoteMarkers(pageText)) {
            const key = `${marker.psNo}|${marker.mappingHash}|${marker.occurrenceId}`;
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
          markersByPage.set(pageNumber, counts);
          if (options.requirePairedNote) {
            const calloutTexts = new Map<string, { raw: string; text: string }>();
            for (const span of readIsoNoteContentSpans(items)) {
              const { psNo, mappingHash, occurrenceId } = span.marker;
              calloutTexts.set(`${psNo}|${mappingHash}|${occurrenceId}`, {
                raw: span.marker.raw,
                text: normalizeVisibleText(items.slice(span.start + 1, span.end).map((item) => item.text).join(' ')),
              });
            }
            calloutTextByPage.set(pageNumber, calloutTexts);
          }
        } finally {
          page.cleanup();
        }
      }
    } finally {
      await lease.release();
    }
  } catch (error) {
    diagnostics.push({
      code: 'PS_ISONOTE_OUTPUT_OPEN_FAILED',
      severity: 'error',
      message: `Unable to reopen and inspect the output PDF: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  for (const marker of options.expectedMarkers) {
    const foundCount = markersByPage.get(marker.pageNumber)?.get(markerKey(marker)) ?? 0;
    const expectedVisibleText = marker.visibleNoteText
      ? normalizeVisibleText(marker.visibleNoteText)
      : '';
    const paired = calloutTextByPage.get(marker.pageNumber)?.get(markerKey(marker));
    const visibleText = options.requirePairedNote
      ? paired?.raw === normalizePsIsonoteMarkerText(versionedMarkerForOccurrence(marker)) ? paired?.text : undefined
      : visibleTextByPage.get(marker.pageNumber);
    const missingCallout = foundCount === 1 && expectedVisibleText.length > 0
      && !visibleText?.includes(expectedVisibleText);
    const status: PsIsonoteMarkerVerificationStatus = foundCount === 0
      ? 'missing'
      : foundCount > 1
        ? 'duplicate'
        : missingCallout
          ? 'missing-callout'
          : 'verified';
    markerResults.push({ ...marker, foundCount, status });
    if (status === 'missing') {
      diagnostics.push(markerDiagnostic(marker, 'PS_ISONOTE_MARKER_MISSING', foundCount));
    } else if (status === 'duplicate') {
      diagnostics.push(markerDiagnostic(marker, 'PS_ISONOTE_MARKER_DUPLICATE', foundCount));
    } else if (status === 'missing-callout') {
      diagnostics.push({
        code: 'PS_ISONOTE_CALLOUT_TEXT_MISSING',
        severity: 'error',
        psNo: marker.psNo,
        pageNumber: marker.pageNumber,
        occurrenceId: marker.occurrenceId,
        message: `${marker.psNo} hidden marker exists, but expected ISONOTE note text is absent from reopened output page ${marker.pageNumber}.`,
      });
    }
  }

  throwIfAborted(options.signal, 'verify ISO Note result');
  const verifiedMarkerCount = markerResults.filter((marker) => marker.status === 'verified').length;
  return {
    verified: diagnostics.length === 0 && verifiedMarkerCount === options.expectedMarkers.length,
    outputSha256,
    outputDocumentKey: options.outputDocumentKey,
    outputDocumentKeyMatchesHash,
    expectedPageCount: options.expectedPageCount,
    actualPageCount,
    expectedMarkerCount: options.expectedMarkers.length,
    verifiedMarkerCount,
    markerResults,
    diagnostics,
  };
}

export { verifyProfessionalCalloutOutput } from '../../annotation-verification/output-verifier';
