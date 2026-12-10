import type {OcrDocumentResult} from './types';
/** The live integration path owns immutable page/diagnostic records. Reuse
 * only the exact previously emitted evidence, not a hash or matching text.
 * New pages, diagnostics, coverage, profiles or document identity require
 * a full derived-state rebuild. The timestamp is progress metadata. */
export function sameOcrProgressEvidence(previous:OcrDocumentResult|undefined,next:OcrDocumentResult):boolean{
 return !!previous&&previous.documentFingerprint===next.documentFingerprint&&
  previous.engineId===next.engineId&&previous.profileId===next.profileId&&
  previous.coverage===next.coverage&&previous.pages.length===next.pages.length&&
  previous.pages.every((page,i)=>page===next.pages[i])&&
  previous.diagnostics.length===next.diagnostics.length&&previous.diagnostics.every((d,i)=>d===next.diagnostics[i]);
}
