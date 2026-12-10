import type {OcrAnyBlock} from './types';
import type {PageId} from '../pages/types';
import type {OcrCorrection,OcrCorrectionTargetType} from './ocrCorrections';
type Target={documentFingerprint:string;pageIndex:number;targetId:string;targetType:OcrCorrectionTargetType;pageId?:PageId};
const key=(target:Target)=>JSON.stringify([target.documentFingerprint,target.pageIndex,target.targetId,target.targetType,target.pageId??null]);
/** Identical correction ownership for rendering and search. A page-local ID
 * never authorizes another page, document or kind of object. */
export function createCorrectionLookup(corrections:readonly OcrCorrection[]){
 return new Map(corrections.map(c=>[key(c),c]));
}
export function getMatchingTargetCorrection(lookup:Map<string,OcrCorrection>,documentFingerprint:string,pageIndex:number,targetId:string,targetType:OcrCorrectionTargetType,pageId?:PageId){
 const target={documentFingerprint,pageIndex,targetId,targetType};
 return (pageId?lookup.get(key({...target,pageId})):undefined)??lookup.get(key(target));
}
export function readingMatchesCorrection(correction:OcrCorrection,text:string):boolean{
 return correction.originalText===text||correction.correctedText===text;
}

// The correction editor's reading is authoritative when present; verified
// math-only blocks also have an editable reading rather than an empty target.
export function blockCorrectionReading(block:OcrAnyBlock):string{
 return block.text??(block.type==='equation'?block.latex??'':'');
}
/** A text correction is not a new structural math verification. Invalidate
 * the original equation representation atomically, retaining editable text.
 * Keep no-change/idempotent corrections and unrelated blocks untouched. */
export function correctedEquationEvidence(block:OcrAnyBlock,nextText:string):Partial<OcrAnyBlock>{
 if(block.type!=='equation'||nextText===blockCorrectionReading(block))return {};
 return {latex:undefined,latexVerified:false,verificationStatus:'draft'};
}
