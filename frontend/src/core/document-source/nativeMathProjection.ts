import type {OcrAnyBlock,OcrPageResult,OcrWord,NativeOcrTextRun} from '../ocr/types';
import {projectRectWithAffineTransform} from '../ocr/ocrViewportGeometry';

export type SourceMathAtom={type:'text';text:string}|{type:'sub'|'super';base:string;script:string}|{type:'fraction';numerator:SourceMathAtom[];denominator:SourceMathAtom[];/** Exact source interval replaced by an explicitly observed OCR alternative, possibly empty. */observedSourceLiteral?:string};
/** The slash represents the separately witnessed painted fraction rule in
 * the editable linear fallback, not an additional source text run. */
export function sourceMathLiteral(a:SourceMathAtom):string{
 if(a.type==='text')return a.text;
 if(a.type==='fraction')return a.observedSourceLiteral??(a.numerator.map(sourceMathLiteral).join('')+'/'+a.denominator.map(sourceMathLiteral).join(''));
 return a.base+a.script;
}
export interface SourceMathSpan {start:number;end:number;atoms:SourceMathAtom[]}
export interface SourceMathProjection {text:string;spans:SourceMathSpan[]}
const relation=/[=≈≠≤≥∝]/u;
const symbolFont=(r:NativeOcrTextRun)=>/\b(?:symbol|opensymbol|math)\b/iu.test(r.fontFamily??'');
const functionWords=/\b(?:sin|cos|tan|log|ln|exp|lim)\b/giu;
const compact=(s:string)=>s.replace(/[\s\u20d7]/gu,'');
const validSize=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0;
const right=(r:{x:number;width:number})=>r.x+r.width;
const bottom=(r:{y:number;height:number})=>r.y+r.height;
function expression(text:string,requiresRelation:boolean){
 if(!text||text.length>120||/[\n\t]/u.test(text)||! /^[\p{L}\p{N}\p{M}\p{Sm} .,%°·()/−+]+$/u.test(text))return false;
 if(/\p{L}{4,}/u.test(text.replace(functionWords,'')))return false;
 // An orphan vector mark must remain visible for review rather than acquire
 // a guessed owner when entering the Word math model.
 for(let i=0;i<text.length;i++)if(text[i]==='\u20d7'&&!/\p{L}/u.test(text[i-1]??''))return false;
 const parts=text.split(relation);
 return relation.test(text)?parts.every(p=>/[\p{L}\p{N}]/u.test(p)):!requiresRelation&&/[\p{Script=Greek}\u20d7∑∫√]/u.test(text);
}
function indexedRuns(runs:readonly NativeOcrTextRun[]){
 let offset=0;
 return runs.map(r=>{const start=offset;offset+=r.text.length;return {...r,start,end:offset};});
}
/** Derived, non-authoritative math projection from uniquely owned native
 * source readings. It never consumes or changes page words/blocks. */
export function createNativeMathProjector(page:OcrPageResult):(block:OcrAnyBlock)=>SourceMathProjection|undefined{
 const transform=page.viewportTransform;
 if(!transform||page.geometryProvenance!=='pdf-user-space-v2')return ()=>undefined;
 const wordsById=new Map<string,OcrWord[]>(),claims=new Map<string,number>();
 for(const w of page.words??[]){const list=wordsById.get(w.id)??[];list.push(w);wordsById.set(w.id,list);}
 for(const b of page.blocks)for(const id of new Set(b.wordIds??[]))claims.set(id,(claims.get(id)??0)+1);
 const projected=page.blocks.map(b=>({b,rect:projectRectWithAffineTransform(b.rect,transform)}));
 const lines=new Map((page.lines??[]).map(l=>[l.id,l]));
 const pageIndex=page.pageIndex??page.pageNumber-1;
 return block=>{
  const text=block.text??'',runs=block.nativeTextRuns;
  if(block.type!=='paragraph'||block.source!=='native-pdf'||!runs?.length||runs.map(r=>r.text).join('')!==text||
   !block.wordIds?.length||new Set(block.wordIds).size!==block.wordIds.length||!block.lineIds?.length)return;
  const sourceWords=block.wordIds.map(id=>wordsById.get(id));
  if(sourceWords.some((ws,i)=>ws?.length!==1||claims.get(block.wordIds![i])!==1||ws[0].source!=='native-pdf'||ws[0].pageIndex!==pageIndex||
   ws[0].blockId!==block.id||(page.pageId&&ws[0].pageId!==page.pageId)))return;
  const words=sourceWords.map(ws=>ws![0]);
  if(words.map(w=>compact(w.text)).join('')!==compact(text)||
   words.reduce((n,w)=>n+(w.text.match(/\u20d7/gu)?.length??0),0)!==(text.match(/\u20d7/gu)?.length??0))return;
  // Only horizontal source lines with witnessed orientation are interpreted.
  if(block.lineIds.some(id=>{const l=lines.get(id),n=l?.nativeBaseline;if(!l||l.blockId!==block.id||!n)return true;
   const [a,b,c,d]=transform,[u,v]=n.axis,dx=a*u+c*v,dy=b*u+d*v;
   return !Number.isFinite(dx)||dx<=0||Math.abs(dy)>.05*dx;}))return;
  const charOwner=words.flatMap(w=>Array.from({length:compact(w.text).length},()=>w));
  const ownerAt=new Map<number,OcrWord>();let char=0;
  for(let i=0;i<text.length;i++)if(!/[\s\u20d7]/u.test(text[i]))ownerAt.set(i,charOwner[char++]);
  const positioned=indexedRuns(runs);
  const makeSpan=(start:number,end:number):SourceMathSpan|undefined=>{
   while(start<end&&/\s/u.test(text[start]))start++;
   while(end>start&&/\s/u.test(text[end-1]))end--;
   const literal=text.slice(start,end);
   const local=positioned.filter(r=>r.start<end&&r.end>start);
   if(!local.length||!expression(literal,false)||local.some(r=>!validSize(r.fontSizePt)))return;
   const baseSize=Math.max(...local.map(r=>r.fontSizePt!));
   const scripts:{start:number;end:number;baseStart:number;type:'sub'|'super'}[]=[];
   for(const r of local){
    if(r.fontSizePt!>=baseSize*.8)continue;
    // A smaller run is not automatically a script. Require a distinct,
    // adjacent native source word and measured displacement from its base.
    const rawStart=Math.max(start,r.start),rawEnd=Math.min(end,r.end);
    const token=text.slice(rawStart,rawEnd).trim();
    if(!/^[\p{L}\p{N}]{1,4}$/u.test(token)||r.fontSizePt!<baseSize*.45)return;
    const scriptStart=rawStart+text.slice(rawStart,rawEnd).indexOf(token),scriptEnd=scriptStart+token.length;
    let baseIndex=scriptStart-1;while(baseIndex>=start&&/[\s\u20d7]/u.test(text[baseIndex]))baseIndex--;
    if(baseIndex<start||!/\p{L}|\p{N}/u.test(text[baseIndex]))return;
    const base=ownerAt.get(baseIndex),script=ownerAt.get(scriptStart);
    if(!base||!script||base.id===script.id||compact(script.text)!==token||base.lineId!==script.lineId||
     [...Array(token.length)].some((_,i)=>ownerAt.get(scriptStart+i)!==script))return;
    const a=projectRectWithAffineTransform(base.bbox,transform),b=projectRectWithAffineTransform(script.bbox,transform);
    const dx=b.x-right(a),dy=bottom(b)-bottom(a);
    if(a.height<=0||b.height/a.height<.45||b.height/a.height>=.8||dx<-.12*a.height||dx>.4*a.height||
     Math.abs(dy)<.1*a.height||Math.abs(dy)>.7*a.height)return;
    scripts.push({start:scriptStart,end:scriptEnd,baseStart:baseIndex,type:dy>0?'sub':'super'});
   }
   const atoms:SourceMathAtom[]=[];let cursor=start;
   for(const s of scripts){
    if(s.baseStart<cursor)return;
    if(s.baseStart>cursor)atoms.push({type:'text',text:text.slice(cursor,s.baseStart)});
    atoms.push({type:s.type,base:text.slice(s.baseStart,s.start),script:text.slice(s.start,s.end)});cursor=s.end;
   }
   if(cursor<end)atoms.push({type:'text',text:text.slice(cursor,end)});
   return {start,end,atoms};
  };
  // Numbered or isolated complete display expressions. Adjacent fragments
  // (stacked numerator/denominator, scripts, label) are not guessed into an
  // equation. They remain normal editable source text.
  if(block.lineIds.length===1){
   const label=positioned.at(-1),size=Math.max(...runs.map(r=>r.fontSizePt??0));
   const end=label&&/^\s*\(\d+\)\s*$/u.test(label.text)&&validSize(label.fontSizePt)&&label.fontSizePt<size*.85?label.start:text.length;
   const candidate=text.slice(0,end).trim();
   if(expression(candidate,true)&&positioned.some(r=>symbolFont(r)&&relation.test(r.text))){
    const a=projectRectWithAffineTransform(block.rect,transform);
    const competing=projected.some(({b,rect})=>b.id!==block.id&&b.source==='native-pdf'&&b.type==='paragraph'&&
     b.lineIds?.length===1&&(b.text??'').trim().length<=32&&rect.x<right(a)+size*.25&&right(rect)>a.x-size*.25&&
     rect.y<bottom(a)+size*.65&&bottom(rect)>a.y-size*.65);
    if(!competing){const span=makeSpan(0,end);if(span)return {text,spans:[span]};}
    return;
   }
  }
  // Inline math needs an explicit typography boundary from surrounding prose.
  // Ordinary italic text or a lone '=' in an engineering sentence is not
  // sufficient. Distinct small scripts are only admitted by makeSpan above.
  const prose=positioned.filter(r=>validSize(r.fontSizePt)&&!r.italic&&!r.bold&&!symbolFont(r)&&/\p{L}{4,}/u.test(r.text.replace(functionWords,'')));
  if(!prose.length)return;
  const sizeWeights=new Map<number,number>();
  for(const r of prose)sizeWeights.set(r.fontSizePt!, (sizeWeights.get(r.fontSizePt!)??0)+r.text.length);
  const body=[...sizeWeights].sort((a,b)=>b[1]-a[1])[0][0];
  const mathRun=(r:typeof positioned[number])=>!r.bold&&validSize(r.fontSizePt)&&!r.text.includes('\n')&&
   (symbolFont(r)||Math.abs(r.fontSizePt-body)>.025*body)&&!/\p{L}{4,}/u.test(r.text.replace(functionWords,''));
  const spans:SourceMathSpan[]=[];
  for(let i=0;i<positioned.length;){
   if(!mathRun(positioned[i])){i++;continue;}
   const first=i;while(i<positioned.length&&mathRun(positioned[i]))i++;
   const group=positioned.slice(first,i),start=group[0].start,end=group.at(-1)!.end;
   if(!group.some(r=>r.italic||symbolFont(r)))continue;
   const span=makeSpan(start,end);
   if(span)spans.push(span);
  }
  return spans.length?{text,spans}:undefined;
 };
}
