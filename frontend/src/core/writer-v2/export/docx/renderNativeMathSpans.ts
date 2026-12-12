import {Math as WordMath,MathRun,MathSubScript,MathSuperScript,MathFraction,XmlComponent,type MathComponent} from 'docx';
import {sourceMathLiteral,type SourceMathProjection,type SourceMathAtom} from '../../../document-source/nativeMathProjection';
import type {PortableInlineText} from './types';
import {renderInlineTextRuns} from './renderTextRuns';
/** docx 9.7 does not expose a native accent class. Use its public XML
 * component API to express the OMML accent schema with constant tag names
 * and the witnessed combining vector mark, never raw XML from a source. */
class MathNode extends XmlComponent {
 constructor(name:string,children:XmlComponent[]){super(name);this.root.push(...children);}
}
class VectorCharacter extends XmlComponent {
 constructor(){super('m:chr');this.root.push({_attr:{'m:val':'\u20d7'}});}
}
function renderMathText(text:string):MathComponent[]{
 const children:MathComponent[]=[];let from=0;
 for(const m of text.matchAll(/\p{L}\u20d7/gu)){
  const index=m.index!;
  if(index>from)children.push(new MathRun(text.slice(from,index)));
  children.push(new MathNode('m:acc',[new MathNode('m:accPr',[new VectorCharacter()]),new MathNode('m:e',[new MathRun(m[0].slice(0,-1))])]));
  from=index+m[0].length;
 }
 if(from<text.length)children.push(new MathRun(text.slice(from)));
 return children;
}
function renderAtom(a:SourceMathAtom):MathComponent[]{
 if(a.type==='text')return renderMathText(a.text);
 if(a.type==='fraction')return [new MathFraction({numerator:a.numerator.flatMap(renderAtom),denominator:a.denominator.flatMap(renderAtom)})];
 const children=renderMathText(a.base);
 return [a.type==='sub'?new MathSubScript({children,subScript:renderMathText(a.script)}):
  new MathSuperScript({children,superScript:renderMathText(a.script)})];
}
function validAtom(a:SourceMathAtom):boolean{
 if(a.type==='text')return !!a.text;
 if(a.type==='fraction'){
  if(a.observedSourceLiteral!==undefined){const numeric=(atoms:SourceMathAtom[])=>atoms.length===1&&atoms[0].type==='text'&&/^\d{1,12}$/u.test(atoms[0].text);return typeof a.observedSourceLiteral==='string'&&numeric(a.numerator)&&numeric(a.denominator);}
  return !!a.numerator.length&&!!a.denominator.length&&a.numerator.every(validAtom)&&a.denominator.every(validAtom);
 }
 return !!a.base&&!!a.script;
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
   !s.atoms.length||s.atoms.map(sourceMathLiteral).join('')!==text.slice(s.start,s.end)||
   slice(s.start,s.end).some(r=>r.href)||s.atoms.some(a=>!validAtom(a)))return renderInlineTextRuns(children);
  previous=s.end;
 }
 const result:(ReturnType<typeof renderInlineTextRuns>[number]|WordMath)[]=[];
 const pushText=(start:number,end:number)=>{if(end>start)result.push(...renderInlineTextRuns(slice(start,end)));};
 let cursor=0;
 for(const s of projection.spans){
  pushText(cursor,s.start);
  result.push(new WordMath({children:s.atoms.flatMap(renderAtom)}));
  cursor=s.end;
 }
 pushText(cursor,text.length);
 return result;
}
