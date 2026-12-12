import type {OcrPageResult,OcrAnyBlock,OcrWord} from '../types';
import type {SourceMathAtom,SourceMathProjection} from '../../document-source/nativeMathProjection';
import {sourceMathLiteral} from '../../document-source/nativeMathProjection';
import {createRasterInlineMathProjector} from './rasterInlineMath';
import {currentRasterSymbols} from '../engines/rasterSymbolEvidence';
import {inferEngineeringScripts} from '../engines/engineeringScriptGeometry';

const compact=(s:string)=>s.replace(/\s/gu,'').normalize('NFC');
/** Raster equation candidates remain unverified readings. Promote only
 * complete, uniquely owned literal symbols to the existing editable math
 * model. Never execute or serialize an inferred LaTeX draft. */
export function createRasterMathProjector(page:OcrPageResult){
 const inline=createRasterInlineMathProjector(page);
 const words=new Map<string,OcrWord[]>(),claims=new Map<string,number>();
 for(const w of page.words??[]){const a=words.get(w.id)??[];a.push(w);words.set(w.id,a);}
 for(const b of page.blocks)for(const id of new Set([...(b.wordIds??[]),...(b.rows??[]).flatMap(r=>r.cells.flatMap(c=>c.wordIds??[]))]))claims.set(id,(claims.get(id)??0)+1);
 const index=page.pageIndex??page.pageNumber-1;
 return (block:OcrAnyBlock):SourceMathProjection|undefined=>{
  if(block.type==='paragraph')return inline(block);
  if(page.geometryProvenance!=='pdf-user-space-v2'||block.type!=='equation'||block.source!=='ocr-equation-candidate'||block.latexVerified===true||
   !block.wordIds?.length||new Set(block.wordIds).size!==block.wordIds.length||block.lineIds?.length!==1)return;
  const matching=(page.lines??[]).filter(l=>l.id===block.lineIds![0]&&l.pageIndex===index);
  if(matching.length!==1||matching[0].source==='native-pdf'||matching[0].wordIds.length!==block.wordIds.length||
   matching[0].wordIds.some((id,i)=>id!==block.wordIds![i])||(page.pageId&&matching[0].pageId!==page.pageId))return;
  const ws=block.wordIds.map(id=>words.get(id));
  if(ws.some((a,i)=>a?.length!==1||claims.get(block.wordIds![i])!==1||a[0].source==='native-pdf'||a[0].pageIndex!==index||
   a[0].lineId!==matching[0].id||(page.pageId&&a[0].pageId!==page.pageId)||!currentRasterSymbols(a[0])?.length))return;
  const reading=block.text??'',ordered=ws.map(a=>a![0]);
  if(!reading||reading.length>120||/[\r\n\t]/u.test(reading)||compact(ordered.map(w=>w.text).join(''))!==compact(reading)||compact(matching[0].text)!==compact(reading))return;
  const label=/\s+\(\d+\)\s*$/u.exec(reading),end=label?.index??reading.trimEnd().length,start=reading.length-reading.trimStart().length;
  const expression=reading.slice(start,end),parts=expression.split(/[=≈≠≤≥∝]/u);
  if(parts.length<2||parts.some(p=>!/\p{L}|\p{N}/u.test(p))||
   !/^[\p{L}\p{N}\p{M}\p{Sm} .()+−*/·°-]+$/u.test(expression)||/\p{L}{4,}/u.test(expression.replace(/\b(?:sin|cos|tan|log|ln|exp|lim)\b/giu,'')))return;
  // A multi-letter engineering identifier followed by a value is not
  // automatically a mathematical equation. Require a variable or explicit
  // mathematical glyph, and another variable/operator on the right.
  if(!/^\s*\p{L}\s*$/u.test(parts[0])&&!/(?:\p{Script=Greek}|∑|\u20d7)/u.test(expression)&&!/[+−*/·]/u.test(parts[0]))return;
  if(!/[\p{L}+−*/·]/u.test(parts.slice(1).join(''))&&!/(?:\p{Script=Greek}|∑|\u20d7)/u.test(expression))return;
  let depth=0;for(const ch of expression){if(ch==='(')depth++;if(ch===')'&&--depth<0)return;}if(depth!==0)return;
  // Preserve source whitespace and symbols exactly. Existing measured
  // within-word script hypotheses supply real base/script pairs.
  const owners=ordered.flatMap(w=>Array.from({length:compact(w.text).length},()=>w));
  const indices=Array.from({length:reading.length},(_,i)=>i).filter(i=>!/\s/u.test(reading[i]));
  if(indices.length!==owners.length)return;
  const scripts:{base:number;script:number;kind:'sub'|'super'}[]=[];
  let offset=0;
  for(const w of ordered){
   const literal=compact(w.text),e=w.rasterEvidence!;
   const hint=inferEngineeringScripts(w.text,e.symbols.map(s=>({text:s.text,bbox:{x0:s.pixelBox.x,y0:s.pixelBox.y,x1:s.pixelBox.x+s.pixelBox.width,y1:s.pixelBox.y+s.pixelBox.height}})));
   if(hint)for(const [kind,list] of [['sub',hint.lowered],['super',hint.raised]] as const)for(const i of list){
    const base=indices[offset+i-1],script=indices[offset+i];
    if(i>0&&script===base+1&&base>=start&&script<end)scripts.push({base,script,kind});
   }
   offset+=literal.length;
  }
  const atoms:SourceMathAtom[]=[];let cursor=start;
  for(const s of scripts.sort((a,b)=>a.base-b.base)){
   if(s.base<cursor)return;
   if(s.base>cursor)atoms.push({type:'text',text:reading.slice(cursor,s.base)});
   atoms.push({type:s.kind,base:reading[s.base],script:reading[s.script]});cursor=s.script+1;
  }
  if(cursor<end)atoms.push({type:'text',text:reading.slice(cursor,end)});
  if(!atoms.length||atoms.map(sourceMathLiteral).join('')!==expression)return;
  return {text:reading,spans:[{start,end,atoms}]};
 };
}
