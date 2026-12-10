import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { applyAcroFormUpdatesToDocument } from '@/core/pdf-forms/acroFormEngine';
import { appendCustomBookmarksToDocument } from '@/core/pdf/pdfOutlines';
import type { AcroFormFieldValue } from '@/core/pdf-forms/types';
import type { AppBookmark } from '@/core/bookmarks/types';

/** Final, page-preserving publication operations share one parsed context.
 * Keep standalone byte APIs and independent recovery unchanged. The exact
 * output count comes from this context after save, including default-page
 * insertion when applicable. An unchanged input retains its original bytes. */
export async function composePublicationMetadata(
  bytes: Uint8Array,
  input: {
    formFieldValues?: Readonly<Record<string, AcroFormFieldValue>>;
    flattenFormFields: boolean;
    customBookmarks?: readonly AppBookmark[];
  },
): Promise<{ bytes: Uint8Array; pageCount: number } | undefined> {
  const updateForms = input.flattenFormFields || Object.keys(input.formFieldValues ?? {}).length > 0;
  const updateOutlines = Boolean(input.customBookmarks?.length);
  if (!updateForms && !updateOutlines) return;
  const lib = await pdfLib();
  const doc = await lib.PDFDocument.load(bytes, { updateMetadata: false });
  const formChanged = updateForms && applyAcroFormUpdatesToDocument(
    doc, lib, input.formFieldValues ?? {}, { flatten: input.flattenFormFields },
  );
  // The standalone form serializer adds a default page on an empty page
  // tree. Preserve that existing behavior before resolving bookmark targets.
  if (formChanged && updateOutlines && doc.getPageCount() === 0) doc.addPage();
  const outlineChanged = updateOutlines && appendCustomBookmarksToDocument(doc, lib, input.customBookmarks!);
  const next = formChanged || outlineChanged
    ? await doc.save({ useObjectStreams: false, ...(formChanged ? { updateFieldAppearances: false } : {}) })
    : bytes;
  return { bytes: next, pageCount: doc.getPageCount() };
}
