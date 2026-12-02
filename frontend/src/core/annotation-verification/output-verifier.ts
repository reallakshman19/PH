// src/core/annotation-verification/output-verifier.ts
// Per-operation verification is limited to the output that the current operation can
// actually produce. PS/ISONOTE identity markers are appended by later recipe steps and
// are verified once, after the complete macro transaction has finished.

import { PdfRendererAdapter } from '../../adapters/pdf-renderer/PdfRendererAdapter';
import { raceWithAbort, throwIfAborted } from '../cancellation/operationCancellation';
import type { VerificationReport } from '../macro/psIsonote/professional/verificationCore';
import type { ProfessionalCalloutModel } from '../macro/psIsonote/professional/model';

function normalizeSearchableText(value: string): string {
  return value.toUpperCase().replace(/\s+/g, '');
}

function expectedVisibleText(callout: ProfessionalCalloutModel): {
  tagHeader: string;
  notePrefix: string;
} {
  return {
    tagHeader: /^Tag(\s*No\.|:|\s)/i.test(callout.tag)
      ? callout.tag
      : `Tag: ${callout.tag}`,
    notePrefix: callout.note.startsWith('ISO Note: ')
      ? callout.note
      : `ISO Note: ${callout.note}`,
  };
}

/**
 * Verifies the visible, searchable text written by professional callout operations.
 *
 * Marker verification is intentionally excluded here. The PS/ISONOTE recipe writes
 * versioned markers after all callout operations, so requiring a marker at this step
 * would reject a valid intermediate state and discard the newly written PDF bytes.
 */
export async function verifyProfessionalCalloutOutput(
  outputBytes: Uint8Array,
  expectedCallouts: ProfessionalCalloutModel[],
  writtenPages: readonly number[],
  signal?: AbortSignal,
): Promise<VerificationReport> {
  const operation = 'professional callout verification';
  throwIfAborted(signal, operation);

  // The selector is already resolved by the writer. Never scan other pages:
  // a note on an unrelated page cannot attest to this write.
  const pages = [...new Set(writtenPages)];
  if (!pages.length) throw new Error('Professional callout verification has no written pages.');
  const pendingLease = PdfRendererAdapter.acquireDocument(outputBytes);
  const lease = await raceWithAbort(pendingLease, signal, operation, () => {
    void pendingLease.then(lateLease => lateLease.release()).catch(() => undefined);
  });
  const missingTextErrors: string[] = [];
  let verifiedCount = 0;

  try {
    for (const pageNumber of pages) {
      if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > lease.doc.numPages) {
        throw new Error(`Invalid written page ${pageNumber} for professional callout verification.`);
      }
    }
    for (const pageNumber of pages) {
      throwIfAborted(signal, operation);
      const pendingPage = lease.doc.getPage(pageNumber);
      const page = await raceWithAbort(pendingPage, signal, operation, () => {
        void pendingPage.then(latePage => latePage.cleanup()).catch(() => undefined);
      });
      try {
        const textItems = await PdfRendererAdapter.getPageTextItems(page, 1, signal, { strict: true });
        const searchableText = normalizeSearchableText(textItems.map((item) => item.text).join(' '));
        for (const expected of expectedCallouts) {
          const { tagHeader, notePrefix } = expectedVisibleText(expected);
          const hasTag = searchableText.includes(normalizeSearchableText(tagHeader));
          const hasNote = searchableText.includes(normalizeSearchableText(notePrefix));
          if (!hasTag || !hasNote) {
            missingTextErrors.push(
              `Expected visible searchable text for occurrence ${expected.id} ` +
              `(${tagHeader} / ${notePrefix}) is absent from written PDF page ${pageNumber}.`,
            );
            continue;
          }
          verifiedCount += 1;
        }
      } finally {
        page.cleanup();
      }
    }
  } finally {
    await lease.release();
  }

  return {
    passed: missingTextErrors.length === 0 && verifiedCount === expectedCallouts.length * pages.length,
    verifiedCount,
    missingMarkerErrors: [],
    duplicateErrors: [],
    mismatchErrors: [],
    missingTextErrors,
  };
}
