import type {OcrAnyBlock,OcrPageResult} from '../types';
import type {SourceMathProjection,SourceMathSpan,SourceMathAtom} from '../../document-source/nativeMathProjection';
import {cloneNumericFractionEvidence,corroboratedNumericOperands} from '../engines/numericFractionEvidence';
import {currentRasterSymbols} from '../engines/rasterSymbolEvidence';
const normal=(s:string)=>s.replace(/\s+/gu,' ').trim();
const valid=(b:{x:number;y:number;width:number;height:number})=>[b.x,b.y,b.width,b.height].every(Number.isFinite)&&b.width>0&&b.height>0;
/** The original raw block remains untouched. Render a separately observed
 * fraction only at its unique positioned source interval. Surrounding OCR
 * literals (even incorrect ones) are retained, and the export warns that
 * the replacement is a corroborated alternative, not a verified equation. */
export function createRasterNumericFractionProjector(page:OcrPageResult){
 const reviews=cloneNumericFractionEvidence(page.rasterNumericFractions),index=page.pageIndex??page.pageNumber-1;
 if(!reviews.length||page.pageType!=='scanned'||page.geometryProvenance!=='pdf-user-space-v2')return (_block:OcrAnyBlock,other?:SourceMathProjection)=>other;
 const words=new Map<string,NonNullable<OcrPageResult['words']>>(),lines=new Map<string,NonNullable<OcrPageResult['lines']>>(),claims=new Map<string,number>();
 for(const w of page.words??[]){const a=words.get(w.id)??[];a.push(w);words.set(w.id,a);}
 for(const l of page.lines??[]){const a=lines.get(l.id)??[];a.push(l);lines.set(l.id,a);}
 for(const b of page.blocks)for(const id of new Set([...(b.wordIds??[]),...(b.rows??[]).flatMap(r=>r.cells.flatMap(c=>c.wordIds??[]))]))claims.set(id,(claims.get(id)??0)+1);
 return (block:OcrAnyBlock,other?:SourceMathProjection):SourceMathProjection|undefined=>{
  const text=block.text??'',ids=block.wordIds??[],tokens=[...text.matchAll(/\S+/gu)];
  if(!['paragraph','equation'].includes(block.type)||block.source==='native-pdf'||block.latexVerified||!block.lineIds?.length||!ids.length||new Set(ids).size!==ids.length||tokens.length!==ids.length)return other;
  const owned=ids.map(id=>words.get(id));
  if(owned.some((a,i)=>a?.length!==1||a[0].text!==tokens[i][0]||a[0].pageIndex!==index||a[0].source==='native-pdf'||(page.pageId&&a[0].pageId!==page.pageId)||claims.get(ids[i])!==1))return other;
  const proposals:SourceMathSpan[]=[];
  for(const r of reviews){
   if(!block.lineIds.includes(r.lineId)||reviews.filter(v=>v.lineId===r.lineId).length!==1)continue;
   const l=lines.get(r.lineId);if(l?.length!==1||l[0].pageIndex!==index||l[0].source==='native-pdf'||(page.pageId&&l[0].pageId!==page.pageId)||normal(l[0].text)!==normal(r.sourceText)||l[0].wordIds.length!==r.wordIds.length||l[0].wordIds.some((id,i)=>id!==r.wordIds[i]))continue;
   const at=r.wordIds.map(id=>ids.indexOf(id));if(at.some((v,i)=>v<0||(i>0&&v!==at[i-1]+1)))continue;
   const ws=at.map(i=>owned[i]![0]);if(normal(ws.map(w=>w.text).join(' '))!==normal(r.sourceText)||ws.some(w=>w.lineId!==r.lineId||!currentRasterSymbols(w)?.length))continue;
   const glyphs=ws.flatMap((w,i)=>{let offset=tokens[at[i]].index!;return w.rasterEvidence!.symbols.map(s=>{const start=offset;offset+=s.text.length;return {start,end:offset,text:s.text,box:s.pixelBox};});});
   if(!glyphs.length||glyphs.some(g=>!valid(g.box)||text.slice(g.start,g.end)!==g.text))continue;
   const a=r.rule.x,b=r.rule.x+r.rule.width,slack=Math.max(1,r.rule.height),top=r.numerator.y,bottom=r.denominator.y+r.denominator.height;
   const inside=glyphs.filter(g=>g.box.x>=a-slack&&g.box.x+g.box.width<=b+slack&&g.box.y<bottom&&g.box.y+g.box.height>top);
   const before=glyphs.filter(g=>g.box.x+g.box.width<=a),after=glyphs.filter(g=>g.box.x>=b);
   // Every recognized symbol belongs wholly to the fraction or to one of
   // its sides. A symbol bridging the boundary is not silently deleted.
   if(glyphs.some(g=>!inside.includes(g)&&!before.includes(g)&&!after.includes(g)))continue;
   const left=before.at(-1),right=after[0];if(!left||left.text!=='='||a-left.box.x-left.box.width>Math.max(3,left.box.height)||right&&right.start<=left.end-1||r.rule.y<left.box.y-left.box.height||r.rule.y>left.box.y+2*left.box.height||bottom-top>8*left.box.height)continue;
   const numeric=corroboratedNumericOperands(r.readings,r.corroboration);if(!numeric)continue;
   let start:number,end:number,sourceLiteral:string,atoms:SourceMathAtom[]=[];
   if(inside.length){
    start=inside[0].start;end=inside.at(-1)!.end;sourceLiteral=text.slice(start,end);
    if(start<left.end||right&&end>right.start||inside.some((g,i)=>i>0&&g.start<inside[i-1].end)||sourceLiteral.replace(/\s/gu,'')!==inside.map(g=>g.text).join(''))continue;
   }else{
    // An unread region between observed relations can supply missing digits
    // without inventing the relation itself. Anchor to that existing glyph.
    if(!right||right.text!=='='||right.box.x-b>Math.max(3,right.box.height)||text.slice(left.end,right.start).trim())continue;
    start=left.start;end=left.end;sourceLiteral='';atoms=[{type:'text',text:left.text}];
   }
   atoms.push({type:'fraction',numerator:[{type:'text',text:numeric.numerator}],denominator:[{type:'text',text:numeric.denominator}],observedSourceLiteral:sourceLiteral});
   proposals.push({start,end,atoms});
  }
  if(!proposals.length)return other;
  const spans=[...(other?.text===text?other.spans:[]),...proposals].sort((a,b)=>a.start-b.start);
  if(spans.some((s,i)=>i>0&&s.start<spans[i-1].end))return other;
  return {text,spans};
 };
}
