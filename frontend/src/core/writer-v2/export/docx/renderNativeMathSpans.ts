import {Math as WordMath,MathRun,MathSubScript,MathSuperScript} from 'docx';
import type {SourceMathProjection,SourceMathAtom} from '../../../document-source/nativeMathProjection';
import type {PortableInlineText} from './types';
import {renderInlineTextRuns} from './renderTextRuns';
const literal=(a:SourceMathAtom)=>a.type==='text'?a.text:a.base+a.script;
function renderAtom(a:SourceMathAtom){
 if(a.type==='text')return new MathRun(a.text);
 const children=[new MathRun(a.base)];
 return a.type==='sub'?new MathSubScript({children,subScript:[new MathRun(a.script)]}):
  new MathSuperScript({children,superScript:[new MathRun(a.script)]});
}
/** One verified source span becomes editable OMML. Keep the surrounding
 * source runs, including equation numbers, typography and line breaks.
 * Any stale/ambiguous projection falls back to the existing editable text. */
export function renderNativeMathSpans(children:PortableInlineText[],projection?:SourceMathProjection){
 if(!projection?.spans.length||children.map(r=>r.text).join('')!==projection.text)return renderInlineTextRuns(children);
 const text=projection.text;
 let offset=0;
 const runs=children.map(r=>{const start=offset;offset+=r.text.length;return {r,start,end:offset};});
 const slice=(start:number,end:number)=>runs.flatMap(({r,start:a,end:b})=>{
  const from=Math.max(a,start),to=Math.min(b,end);
  return to>from?[{...r,text:r.text.slice(from-a,to-a)}]:[];
 });
 let previous=0;
 for(const s of projection.spans){
  if(!Number.isSafeInteger(s.start)||!Number.isSafeInteger(s.end)||s.start<previous||s.end<=s.start||s.end>text.length||
   !s.atoms.length||s.atoms.map(literal).join('')!==text.slice(s.start,s.end)||
   slice(s.start,s.end).some(r=>r.href)||s.atoms.some(a=>a.type!=='text'&&(!a.base||!a.script)))return renderInlineTextRuns(children);
  previous=s.end;
 }
 const result:(ReturnType<typeof renderInlineTextRuns>[number]|WordMath)[]=[];
 const pushText=(start:number,end:number)=>{if(end>start)result.push(...renderInlineTextRuns(slice(start,end)));};
 let cursor=0;
 for(const s of projection.spans){
  pushText(cursor,s.start);
  result.push(new WordMath({children:s.atoms.map(renderAtom)}));
  cursor=s.end;
 }
 pushText(cursor,text.length);
 return result;
}
