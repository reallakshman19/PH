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
