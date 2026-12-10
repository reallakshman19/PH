import type { TextRun } from './content.js';
const plain='0123456789+-−';
const supers='⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻',subs='₀₁₂₃₄₅₆₇₈₉₊₋₋';
/** Loss-aware plain-text projection for formats without run styling.
 * Numeric scripts use Unicode. Other explicit scripts use reversible
 * ^(...) / _(...) notation rather than silently flattening them. */
export function scriptAwareText(text:string,runs?:readonly TextRun[]):string{
 if(!runs?.length||runs.map(r=>r.text).join('')!==text)return text;
 return runs.map(r=>{
  if(r.script!=='super'&&r.script!=='sub')return r.text;
  const chars=r.script==='super'?supers:subs;
  return Array.from(r.text).every(c=>plain.includes(c))?Array.from(r.text,c=>chars[plain.indexOf(c)]).join('')
   :(r.script==='super'?'^(':'_(')+r.text+')';
 }).join('');
}
