import type {OcrDiagnostic,OcrWord} from '../types';

/** Advisory only. OCR cannot prove which of two visually confusable
 * engineering glyphs was printed. Keep the literal reading and physical
 * owner intact; users may correct it in the existing OCR editor. */
export function engineeringLiteralReview(words:readonly OcrWord[],pageIndex:number):OcrDiagnostic[]{
 const results:OcrDiagnostic[]=[];
 for(const word of words){
  const value=word.text.trim();
  let alternative:string|undefined,reason:string|undefined;
  if(/^[O0]\d+(?:\.\d+)?$/u.test(value)){
   alternative='Ø'+value.slice(1);reason='Diameter/leading-zero or letter ambiguity';
  }else if(/^(?:\+-|=\/|\+£)\s*\d+(?:\.\d+)?$/u.test(value)){
   alternative='±'+value.replace(/^(?:\+-|=\/|\+£)\s*/u,'');reason='Tolerance sign ambiguity';
  }else if(/^[–—]\d+(?:\.\d+)?$/u.test(value)){
   alternative='−'+value.slice(1);reason='Minus/dash ambiguity';
  }else if(/^(?:AT|AP)$/u.test(value)){
   alternative='Δ'+value.slice(1);reason='Delta/letter ambiguity';
  }else if(/[?]$/u.test(value)&&/[\p{L}]/u.test(value)&&value.includes('/')){
   reason='Unresolved mathematical glyph; inspect exponent or punctuation';
  }
  if(!reason)continue;
  results.push({level:'warning',code:'OCR_ENGINEERING_LITERAL_REVIEW',pageIndex,targetId:word.id,
   message:reason+': “'+value+'”.'+(alternative?' Possible alternative “'+alternative+'”;':'')+' Original reading retained; inspect the source before correction.'});
 }
 return results;
}
