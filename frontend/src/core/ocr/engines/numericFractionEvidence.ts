import type {PixelRect} from '../layout/fractionBands';
export interface OperandReading {text:string;confidence:number}
export interface FractionReadings {numerator:OperandReading;denominator:OperandReading}
export interface RasterNumericFractionEvidence {
 lineId:string;sourceText:string;wordIds:string[];rule:PixelRect;numerator:PixelRect;denominator:PixelRect;
 readings:FractionReadings;corroboration:FractionReadings;
}
const right=(r:PixelRect)=>r.x+r.width,bottom=(r:PixelRect)=>r.y+r.height;
const rect=(v:unknown):v is PixelRect=>{const r=v as PixelRect;return !!r&&[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.x>=0&&r.y>=0&&r.width>0&&r.height>0;};
const reading=(v:unknown):v is OperandReading=>{const r=v as OperandReading;return !!r&&typeof r.text==='string'&&r.text.length<=160&&Number.isFinite(r.confidence)&&r.confidence>=0&&r.confidence<=100;};
const digits=(s:string)=>s.replace(/\s+/gu,'');
/** Two differently prepared observations must agree on every digit. This is
 * an OCR alternative, not verification of the printed value. No letters,
 * signs, decimals or other glyphs are inferred from a numerical context. */
export function corroboratedNumericOperands(a:FractionReadings|undefined,b:FractionReadings|undefined){
 if(!a||!b||![a.numerator,a.denominator,b.numerator,b.denominator].every(reading))return;
 const n=digits(a.numerator.text),d=digits(a.denominator.text);
 if(!/^\d{1,12}$/u.test(n)||!/^\d{1,12}$/u.test(d)||n!==digits(b.numerator.text)||d!==digits(b.denominator.text)||a.numerator.confidence<60||a.denominator.confidence<60)return;
 return {numerator:n,denominator:d};
}
export function cloneNumericFractionEvidence(value:unknown):RasterNumericFractionEvidence[]{
 if(!Array.isArray(value))return [];
 return value.slice(0,2).flatMap(v=>{
  if(!v||typeof v.lineId!=='string'||!v.lineId||typeof v.sourceText!=='string'||!v.sourceText||v.sourceText.length>160||!Array.isArray(v.wordIds)||!v.wordIds.length||v.wordIds.length>64||v.wordIds.some((id:unknown)=>typeof id!=='string'||!id)||new Set(v.wordIds).size!==v.wordIds.length||!rect(v.rule)||!rect(v.numerator)||!rect(v.denominator)||bottom(v.numerator)>=v.rule.y||v.denominator.y<=bottom(v.rule)||v.numerator.x<v.rule.x||right(v.numerator)>right(v.rule)||v.denominator.x<v.rule.x||right(v.denominator)>right(v.rule)||!corroboratedNumericOperands(v.readings,v.corroboration))return [];
  return [{lineId:v.lineId,sourceText:v.sourceText,wordIds:[...v.wordIds],rule:{...v.rule},numerator:{...v.numerator},denominator:{...v.denominator},readings:{numerator:{...v.readings.numerator},denominator:{...v.readings.denominator}},corroboration:{numerator:{...v.corroboration.numerator},denominator:{...v.corroboration.denominator}}}];
 });
}
