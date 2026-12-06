import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { bakeCalloutElementsIntoPdf, type CalloutExportWarning } from '@/core/callout/exporter';
import type { PdfAnnotation } from '@/core/annotations/types';
import type { NativeDeletionAuthorization } from '@/core/annotations/nativeIntegrity';
import type { PlacedElement } from '@/core/callout/types';
import { writeNativePdfAnnotations, type DeferredNativeAnnotationEdit } from '@/core/pdf-annotations/nativeAnnotationWriter';
import { flattenNativePdfAnnotationsWithPageCount, type RetainedNativeAnnotation } from '@/core/pdf-annotations/flattenNativePdfAnnotations';
import { writeCustomBookmarksToPdfOutlines } from '@/core/pdf/pdfOutlines';
import { applyAcroFormUpdatesToPdf } from '@/core/pdf-forms/acroFormEngine';
import type { AcroFormFieldValue } from '@/core/pdf-forms/types';
import type { AppBookmark } from '@/core/bookmarks/types';

export interface ComposeCommittedPdfInput {
  baseBytes: Uint8Array;
  annotations: PdfAnnotation[];
  writerElements: PlacedElement[];
  /** Caller has loaded the complete managed annotation model for these bytes. */
  replaceManagedAnnotations?: boolean;
  nativeDeletionAuthorization?: NativeDeletionAuthorization;
  /** Retain unsupported appearance edits in the live session and report them on the exported copy. */
  preserveUnsupportedNativeEdits?: boolean;
  /** User-facing best-effort flat copy: leave unsupported native families editable and report them. */
  preserveUnsupportedFlattening?: boolean;
  preserveFileAttachments?: boolean;
  /** Optional custom user bookmarks to append to native PDF `/Outlines`. */
  customBookmarks?: readonly AppBookmark[];
  /** Optional dirty interactive AcroForm values to write before saving/exporting. */
  formFieldValues?: Readonly<Record<string, AcroFormFieldValue>>;
  /** When true on flattened export, flattens AcroForm widgets into page graphics. */
  flattenFormFields?: boolean;
  /** Explicit user copy recovery: never infer native deletion from missing state. */
  recoverIndependentStages?: boolean;
  nativeAuthorizationWarning?: string;
  recoverObjectErrors?: boolean;
}

export interface ComposeCommittedPdfResult {
  bytes: Uint8Array;
  pageCount: number;
  documentKey: string;
  committedAnnotationCount: number;
  committedWriterElementCount: number;
  hadAnnotations: boolean;
  hadWriterElements: boolean;
  writerExportWarnings: CalloutExportWarning[];
  deferredNativeEdits?: DeferredNativeAnnotationEdit[];
  retainedNativeAnnotations?: RetainedNativeAnnotation[];
  recoveryWarnings?: string[];
  annotationRecoveryOutcomes?: {annotationId:string;pageNumber:number;status:'applied'|'retained';reason?:string}[];
}

/**
 * Creates a flattened PDF copy for explicit export/recovery workflows.
 *
 * This path intentionally burns application annotations into page content.
 * Normal Save must use composeEditablePdf() instead.
 */
async function composeCommittedPdfStrict(
  input: ComposeCommittedPdfInput,
): Promise<ComposeCommittedPdfResult> {
  const annotations = Array.isArray(input.annotations) ? input.annotations : [];
  const writerElements = Array.isArray(input.writerElements) ? input.writerElements : [];

  let nextBytes: Uint8Array = new Uint8Array(input.baseBytes);
  const writerExportWarnings: CalloutExportWarning[] = [];
  let deferredNativeEdits: DeferredNativeAnnotationEdit[] | undefined;

  if (writerElements.length > 0) {
    const rawBytes = await bakeCalloutElementsIntoPdf(nextBytes, writerElements, {
      preferSemantic: true,
      allowRasterFallback: true,
      collectWarnings: (warnings) => writerExportWarnings.push(...warnings),
    });
    nextBytes = new Uint8Array(rawBytes.buffer as ArrayBuffer, rawBytes.byteOffset, rawBytes.byteLength);
  }

  if (annotations.length > 0 || input.replaceManagedAnnotations) {
    // Apply pending native edits first, retaining the original /AP resources
    // for unchanged imported annotations. Only an explicitly hydrated caller
    // may remove PDF-native annotations omitted from the local model.
    const native = await writeNativePdfAnnotations(nextBytes, annotations, {
      replaceManagedAnnotations: input.replaceManagedAnnotations,
      nativeDeletionAuthorization: input.nativeDeletionAuthorization,
      sourceBytesForAuthorization: input.baseBytes,
      preserveUnsupportedNativeEdits: input.preserveUnsupportedNativeEdits,
    });
    nextBytes = new Uint8Array(native.bytes);
    deferredNativeEdits = native.deferredNativeEdits;
  }

  // The old PdfEditAdapter.exportWithAnnotations drew simplified HTML/SVG
  // substitutes over the native originals and did not remove /Annots. Baking
  // the real appearance Form XObjects preserves CAD vectors and removes
  // editable annotation identities only in this explicit export path.
  const flattened = await flattenNativePdfAnnotationsWithPageCount(nextBytes, undefined, { preserveUnsupportedAnnotations: input.preserveUnsupportedFlattening, preserveFileAttachments: input.preserveFileAttachments });
  nextBytes = flattened.bytes;
  let serializedPageCount: number | undefined = flattened.pageCount;

  if (
    input.flattenFormFields
    || (input.formFieldValues && Object.keys(input.formFieldValues).length > 0)
  ) {
    const withForm = await applyAcroFormUpdatesToPdf(
      nextBytes,
      input.formFieldValues ?? {},
      { flatten: true },
    );
    serializedPageCount = undefined;
    nextBytes = new Uint8Array(
      withForm.buffer as ArrayBuffer,
      withForm.byteOffset,
      withForm.byteLength,
    );
  }

  if (input.customBookmarks && input.customBookmarks.length > 0) {
    const outlined = await writeCustomBookmarksToPdfOutlines(nextBytes, input.customBookmarks);
    if (outlined !== nextBytes) serializedPageCount = undefined;
    nextBytes = new Uint8Array(
      outlined.buffer as ArrayBuffer,
      outlined.byteOffset,
      outlined.byteLength,
    );
  }

  // Only trust a count from the pass that produced these exact bytes. A
  // later transform or an untouched input still needs its own count.
  const pageCount = serializedPageCount ?? await PdfEditAdapter.countPages(nextBytes);
  const documentKey = await FileAdapter.hashBytes(nextBytes);

  return {
    bytes: new Uint8Array(nextBytes.buffer as ArrayBuffer, nextBytes.byteOffset, nextBytes.byteLength),
    pageCount,
    documentKey,
    committedAnnotationCount: annotations.length - (deferredNativeEdits?.length ?? 0),
    committedWriterElementCount: writerElements.length,
    hadAnnotations: annotations.length > 0,
    hadWriterElements: writerElements.length > 0,
    writerExportWarnings,
    ...(deferredNativeEdits?.length ? { deferredNativeEdits } : {}),
    ...(flattened.retainedAnnotations?.length ? { retainedNativeAnnotations: flattened.retainedAnnotations } : {}),
  };
}

/**
 * Creates the bytes for normal Save / Save As.
 *
 * Writer elements are committed as document content, while annotations are
 * serialized as editable native PDF /Annot objects.
 */
async function composeEditablePdfStrict(
  input: ComposeCommittedPdfInput,
): Promise<ComposeCommittedPdfResult> {
  const annotations = Array.isArray(input.annotations) ? input.annotations : [];
  const writerElements = Array.isArray(input.writerElements) ? input.writerElements : [];

  let nextBytes: Uint8Array = new Uint8Array(input.baseBytes);
  let serializedPageCount: number | undefined;
  let deferredNativeEdits: DeferredNativeAnnotationEdit[] | undefined;
  const writerExportWarnings: CalloutExportWarning[] = [];

  if (writerElements.length > 0) {
    const rawBytes = await bakeCalloutElementsIntoPdf(nextBytes, writerElements, {
      preferSemantic: true,
      allowRasterFallback: true,
      collectWarnings: (warnings) => writerExportWarnings.push(...warnings),
    });
    nextBytes = new Uint8Array(
      rawBytes.buffer as ArrayBuffer,
      rawBytes.byteOffset,
      rawBytes.byteLength,
    );
  }

  if (annotations.length > 0 || input.replaceManagedAnnotations) {
    const native = await writeNativePdfAnnotations(nextBytes, annotations, {
      replaceManagedAnnotations: input.replaceManagedAnnotations,
      nativeDeletionAuthorization: input.nativeDeletionAuthorization,
      sourceBytesForAuthorization: input.baseBytes,
      preserveUnsupportedNativeEdits: input.preserveUnsupportedNativeEdits,
      recoverObjectErrors: input.recoverObjectErrors,
    });
    nextBytes = native.bytes;
    deferredNativeEdits = native.deferredNativeEdits;
    serializedPageCount = native.pageCount;
  }

  if (input.formFieldValues && Object.keys(input.formFieldValues).length > 0) {
    const withForm = await applyAcroFormUpdatesToPdf(
      nextBytes,
      input.formFieldValues,
      { flatten: false },
    );
    serializedPageCount = undefined;
    nextBytes = new Uint8Array(
      withForm.buffer as ArrayBuffer,
      withForm.byteOffset,
      withForm.byteLength,
    );
  }

  if (input.customBookmarks && input.customBookmarks.length > 0) {
    const outlined = await writeCustomBookmarksToPdfOutlines(nextBytes, input.customBookmarks);
    if (outlined !== nextBytes) serializedPageCount = undefined;
    nextBytes = new Uint8Array(
      outlined.buffer as ArrayBuffer,
      outlined.byteOffset,
      outlined.byteLength,
    );
  }

  // Only trust a count from the pass that produced these exact bytes. A
  // later transform or an untouched input still needs its own count.
  const pageCount = serializedPageCount ?? await PdfEditAdapter.countPages(nextBytes);
  const documentKey = await FileAdapter.hashBytes(nextBytes);

  return {
    bytes: new Uint8Array(
      nextBytes.buffer as ArrayBuffer,
      nextBytes.byteOffset,
      nextBytes.byteLength,
    ),
    pageCount,
    documentKey,
    committedAnnotationCount: annotations.length - (deferredNativeEdits?.length ?? 0),
    committedWriterElementCount: writerElements.length,
    hadAnnotations: annotations.length > 0,
    hadWriterElements: writerElements.length > 0,
    writerExportWarnings,
    ...(deferredNativeEdits?.length ? { deferredNativeEdits } : {}),
  };
}

export async function makeCommittedDocumentKey(bytes: Uint8Array): Promise<string> {
  return FileAdapter.hashBytes(bytes);
}

/** Identify genuinely new objects against the actual PDF dictionaries,
 * including unparsed native roots. Never upsert a disputed source object. */
async function independentNewAnnotations(bytes: Uint8Array, annotations: PdfAnnotation[]): Promise<PdfAnnotation[]> {
  const lib = await pdfLib();
  const doc = await lib.PDFDocument.load(bytes, { updateMetadata: false });
  const namesByPage = doc.getPages().map(page => {
    const names = new Set<string>();
    const annots = page.node.lookupMaybe(lib.PDFName.of('Annots'), lib.PDFArray);
    for (let i = 0; annots && i < annots.size(); i++) {
      const dict = annots.lookupMaybe(i, lib.PDFDict);
      if (!dict) continue;
      const name = dict.lookupMaybe(lib.PDFName.of('NM'), lib.PDFString, lib.PDFHexString);
      if (name) names.add(name.decodeText());
    }
    return names;
  });
  const seen = new Set<string>();
  return annotations.filter(item => {
    const data = item.data;
    const names = namesByPage[item.pageNumber - 1];
    if (!names || !item.id || seen.has(item.id) || names.has(item.id)
      || /^(native:p|pdfhub-native-p)/.test(item.id)
      || data.nativeSourceRef || data.nativeOriginalName || data.nativeCopySource
      || data.nativeIdentityAmbiguous || data.nativeEditProvenance || data.nativeAppearanceImported
      || data.nativeAppearanceRef || data.nativeBoxShapeImported
      || data.nativeStampAppearanceKind === 'imported'
      || data.review?.replies.length) return false;
    seen.add(item.id);
    return true;
  });
}

/**
 * Normal composition remains a single pass. If a domain fails, recover
 * independent work on a copy, using only successful immutable byte results.
 * Never retry native edits without their original authorization, never mark
 * the resulting partial copy as a complete Save.
 */
export async function composeEditablePdf(input: ComposeCommittedPdfInput): Promise<ComposeCommittedPdfResult> {
  if (!input.recoverIndependentStages) return composeEditablePdfStrict(input);
  const warnings: string[] = [];
  if (!input.nativeAuthorizationWarning) {
    try { return await composeEditablePdfStrict(input); }
    catch (cause) {
      warnings.push('Combined PDF composition failed; independent recovery attempted: ' + String(cause));
    }
  } else {
    warnings.push('Original annotations retained; pending native edits remain open: ' + input.nativeAuthorizationWarning);
  }

  let bytes = input.baseBytes;
  let annotationCount = 0;
  let writerCount = 0;
  let deferred: DeferredNativeAnnotationEdit[] | undefined;
  const appliedAnnotations=new Set<PdfAnnotation>();
  const retainedReasons=new Map<PdfAnnotation,string>();
  const writerWarnings: CalloutExportWarning[] = [];
  const apply = async (label: string, patch: Partial<ComposeCommittedPdfInput>, reportFailure=true): Promise<boolean> => {
    try {
      const result = await composeEditablePdfStrict({
        baseBytes: bytes, annotations: [], writerElements: [], ...patch,
      });
      bytes = result.bytes;
      annotationCount += result.committedAnnotationCount;
      writerCount += result.committedWriterElementCount;
      writerWarnings.push(...result.writerExportWarnings);
      if (result.deferredNativeEdits?.length) deferred = [...(deferred??[]),...result.deferredNativeEdits];
      for(const item of patch.annotations??[]){
        const issue=result.deferredNativeEdits?.find(edit=>edit.annotationId===item.id&&edit.pageNumber===item.pageNumber);
        if(issue)retainedReasons.set(item,issue.reason);
        else appliedAnnotations.add(item);
      }
      return true;
    } catch (cause) {
      if(reportFailure)warnings.push(label + ' not applied; working edits retained: ' + String(cause));
      for(const item of patch.annotations??[])retainedReasons.set(item,String(cause));
      return false;
    }
  };
  // Native authorization binds to the original bytes: do this before any other
  // transformation. Unverified native edits are preserved, not replayed.
  let annotationsApplied = false;
  if (!input.nativeAuthorizationWarning && (input.annotations.length || input.replaceManagedAnnotations)) {
    annotationsApplied = await apply('Annotations', {
      annotations: input.annotations, replaceManagedAnnotations: input.replaceManagedAnnotations,
      nativeDeletionAuthorization: input.nativeDeletionAuthorization,
      preserveUnsupportedNativeEdits: input.preserveUnsupportedNativeEdits,
      recoverObjectErrors: true,
    });
  }
  if (!annotationsApplied && input.annotations.length) {
    try {
      const additions = await independentNewAnnotations(bytes, input.annotations);
      if (additions.length) {
        // Split only failed groups. A successful subset publishes its bytes
        // once; each failed singleton is reported and retained. Every split
        // strictly shrinks the work, and no sibling is skipped by a retry cap.
        const recover=async(items:PdfAnnotation[]):Promise<void>=>{
          const label=items.length===1?'New annotation '+items[0].id:'Independent new annotations';
          if(await apply(label,{annotations:items},items.length===1))return;
          if(items.length===1)return;
          await new Promise<void>(resolve=>setTimeout(resolve,0));
          const middle=Math.ceil(items.length/2);
          await recover(items.slice(0,middle));
          await recover(items.slice(middle));
        };
        await recover(additions);
      }
    } catch (cause) {
      warnings.push('Independent annotation recovery unavailable: ' + String(cause));
    }
  }
  if (input.writerElements.length) await apply('Callout content', { writerElements: input.writerElements });
  if (input.formFieldValues && Object.keys(input.formFieldValues).length) {
    await apply('Form fields', { formFieldValues: input.formFieldValues });
  }
  if (input.customBookmarks?.length) await apply('Bookmarks', { customBookmarks: input.customBookmarks });
  return {
    bytes, pageCount: await PdfEditAdapter.countPages(bytes), documentKey: await FileAdapter.hashBytes(bytes),
    committedAnnotationCount: annotationCount, committedWriterElementCount: writerCount,
    hadAnnotations: input.annotations.length > 0, hadWriterElements: input.writerElements.length > 0,
    writerExportWarnings: writerWarnings, recoveryWarnings: warnings,
    annotationRecoveryOutcomes:input.annotations.map(item=>appliedAnnotations.has(item)
      ? {annotationId:item.id,pageNumber:item.pageNumber,status:'applied' as const}
      : {annotationId:item.id,pageNumber:item.pageNumber,status:'retained' as const,reason:retainedReasons.get(item)??'Source-bound or incompatible annotation retained in working model.'}),
    ...(deferred?.length ? { deferredNativeEdits: deferred } : {}),
  };
}

/** User-facing copy export. Keep the strict path for archival and mutation callers.
 * When flattening cannot complete, recover independently and preserve the last
 * valid PDF instead of discarding it. Warnings travel with the actual bytes.
 */
export async function composeCommittedPdf(input: ComposeCommittedPdfInput): Promise<ComposeCommittedPdfResult> {
  if (!input.recoverIndependentStages) return composeCommittedPdfStrict(input);
  if (!input.nativeAuthorizationWarning) {
    try { return await composeCommittedPdfStrict(input); }
    catch { /* Recover from the original immutable bytes below. */ }
  }
  const editable = await composeEditablePdf(input);
  const recoveryWarnings = [...(editable.recoveryWarnings ?? [])];
  try {
    const flattened = await flattenNativePdfAnnotationsWithPageCount(editable.bytes, undefined, {
      preserveUnsupportedAnnotations: true, preserveFileAttachments: input.preserveFileAttachments,
    });
    if (flattened.pageCount !== editable.pageCount) throw new Error('Flattening changed the page count');
    if (input.flattenFormFields || Object.keys(input.formFieldValues ?? {}).length) {
      // The editable fallback deliberately keeps form widgets interactive.
      recoveryWarnings.push('Form fields may remain editable in this recovery copy.');
    }
    return {
      ...editable, bytes: flattened.bytes, pageCount: flattened.pageCount,
      documentKey: await FileAdapter.hashBytes(flattened.bytes),
      retainedNativeAnnotations: flattened.retainedAnnotations,
      recoveryWarnings,
    };
  } catch (cause) {
    return { ...editable, recoveryWarnings: [
      ...recoveryWarnings, 'Flattening incomplete; editable annotations retained: ' + String(cause),
    ] };
  }
}
