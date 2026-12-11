/** DocumentSession requires a published active revision ID to equal its
 * document key. Legacy standalone project publication has no revision store
 * and therefore activeRevisionId=null, while preserving the document key.
 * Compare the recorded OCR revision against the actual session content key
 * in that case; never accept a different revision or a mismatched source. */
export interface TableReviewSourceIdentity {
 documentFingerprint:string;
 sourceFingerprintMismatch:boolean;
 result:{documentFingerprint:string;coverage?:{documentFingerprint:string;revisionId?:string|null}}|null;
 session:{documentKey:string|null;activeRevisionId:string|null};
}
export function tableReviewSourceIssue(input:TableReviewSourceIdentity):string|undefined{
 const {result,session,documentFingerprint,sourceFingerprintMismatch}=input;
 if(!result)return 'Source review has no current OCR reading.';
 if(sourceFingerprintMismatch||result.documentFingerprint!==documentFingerprint||result.coverage&&result.coverage.documentFingerprint!==documentFingerprint)
  return 'Source changed: OCR reading belongs to a different PDF.';
 if(session.documentKey!==documentFingerprint)return 'Source changed: current document identity differs.';
 if(session.activeRevisionId&&session.activeRevisionId!==session.documentKey)return 'Source changed: current revision identity differs.';
 const recorded=result.coverage?.revisionId;
 if(recorded&&recorded!==(session.activeRevisionId??session.documentKey))
  return 'Source changed: saved OCR revision differs from current document.';
 return undefined;
}
