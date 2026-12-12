import type {OcrPageResult,OcrAnyBlock,OcrWord,NativeOcrTextRun} from '../ocr/types';
import type {ExistingTextSourceGlyph} from '../existing-text/pageSpaceTextWalker';
import {projectRectWithAffineTransform} from '../ocr/ocrViewportGeometry';

const mark='\u20d7';
const orphan=/[=+−×÷≈≠≤≥∝]\u20d7\s*\p{L}/u;
const compact=(s:string)=>s.replace(/[\s\u20d7]/gu,'');
const marks=(s:string)=>s.match(/\u20d7/gu)?.length??0;
export function hasCompoundVectorCandidate(page:OcrPageResult):boolean{
 return page.geometryProvenance==='pdf-user-space-v2'&&!!page.viewportTransform&&page.blocks.some(b=>b.source==='native-pdf'&&b.type==='paragraph'&&orphan.test(b.text??''));
}
type PositionedGlyph={sourceId:string;text:string;x:number;y:number;height:number;width:number};
type Move={from:number;to:number;glyphId:string};
/** Repair only the order of an already-present combining mark. The existing
 * source-editor glyph reader witnesses the base origin; adjacency in a
 * decoded text run is never enough. Original OCR and PDF are immutable. */
export function projectCompoundVectorMarks(page:OcrPageResult,glyphs:readonly ExistingTextSourceGlyph[]){
 const transform=page.viewportTransform;
 if(!transform||!hasCompoundVectorCandidate(page))return {page,repairs:0};
 const [a,b,c,d,e,f]=transform,index=page.pageIndex??page.pageNumber-1;
 const placed:PositionedGlyph[]=glyphs.flatMap(g=>{
  const [u,v,w,z,x,y]=g.renderMatrix,dx=a*u+c*v,dy=b*u+d*v,h=Math.hypot(a*w+c*z,b*w+d*z),width=g.widthPt*Math.hypot(a,b);
  if(![dx,dy,h,width,x,y].every(Number.isFinite)||dx<=0||Math.abs(dy)>.05*dx||h<=0||width<=0||!g.sourceId)return [];
  return [{sourceId:g.sourceId,text:g.text,x:a*x+c*y+e,y:b*x+d*y+f,height:h,width}];
 });
 const wordById=new Map<string,OcrWord[]>(),claims=new Map<string,number>();
 for(const w of page.words??[]){const v=wordById.get(w.id)??[];v.push(w);wordById.set(w.id,v);}
 for(const block of page.blocks)for(const id of new Set(block.wordIds??[]))claims.set(id,(claims.get(id)??0)+1);
 const lineById=new Map((page.lines??[]).map(l=>[l.id,l]));
 const projections=new Map<string,{block:OcrAnyBlock;moves:Move[];runs:NativeOcrTextRun[]}>();
 for(const block of page.blocks){
  const text=block.text??'',runs=block.nativeTextRuns;
  if(block.source!=='native-pdf'||block.type!=='paragraph'||!orphan.test(text)||!runs?.length||runs.map(r=>r.text).join('')!==text||!block.wordIds?.length||new Set(block.wordIds).size!==block.wordIds.length)continue;
  const ws=block.wordIds.map(id=>wordById.get(id));
  if(ws.some((v,i)=>v?.length!==1||claims.get(block.wordIds![i])!==1||v[0].blockId!==block.id||v[0].source!=='native-pdf'||v[0].pageIndex!==index||(page.pageId&&v[0].pageId!==page.pageId)))continue;
  const words=ws.map(v=>v![0]);
  if(words.map(w=>compact(w.text)).join('')!==compact(text)||words.reduce((n,w)=>n+marks(w.text),0)!==marks(text))continue;
  const offsets=Array.from({length:text.length},(_,i)=>i).filter(i=>!/[\s\u20d7]/u.test(text[i]));
  const moves:Move[]=[];let cursor=0;
  for(let i=0;i<words.length;i++){
   const op=words[i],start=offsets[cursor];cursor+=compact(op.text).length;
   const match=/^([=+−×÷≈≠≤≥∝])\u20d7$/u.exec(op.text.trim());
   if(!match||text[start+1]!==mark)continue;
   const base=words[i+1],first=base?.text.trim().match(/^\p{L}/u)?.[0],to=offsets[cursor];
   if(!base||!first||text[to]!==first||text[to+1]===mark||!/^\s*$/u.test(text.slice(start+2,to))||!op.lineId||base.lineId!==op.lineId||!block.lineIds?.includes(op.lineId))continue;
   const line=lineById.get(op.lineId),n=line?.nativeBaseline;
   if(!n||line.blockId!==block.id||line.pageIndex!==index||(page.pageId&&line.pageId!==page.pageId))continue;
   const [u,v]=n.axis,dx=a*u+c*v,dy=b*u+d*v;
   if(dx<=0||Math.abs(dy)>.05*dx)continue;
   const o=projectRectWithAffineTransform(op.bbox,transform),q=projectRectWithAffineTransform(base.bbox,transform),h=q.height;
   if(![o.x,o.y,o.width,o.height,q.x,q.y,q.width,h].every(Number.isFinite)||h<=0||o.width<=0||q.width<=0||Math.abs(o.height-h)>.1*h||Math.abs(o.y+o.height-q.y-h)>.1*h||q.x<o.x+o.width-.1*h||q.x-o.x-o.width>.4*h)continue;
   const at=(g:PositionedGlyph,box:typeof q)=>Math.abs(g.x-box.x)<=.08*h&&Math.abs(g.y-box.y-box.height)<=.08*h&&Math.abs(g.height-h)<=.1*h;
   const ops=placed.filter(g=>g.text===match[1]&&at(g,o)),bases=placed.filter(g=>/^\p{L}$/u.test(g.text)&&at(g,q));
   if(ops.length!==1||bases.length!==1||bases[0].text!==first)continue;
   const witness=bases[0],arrows=placed.filter(g=>g.text===mark&&Math.abs(g.x-witness.x)<=.15*h&&Math.abs(g.y-witness.y)<=.25*h&&Math.abs(g.height-h)<=.15*h&&g.width/witness.width>=.5&&g.width/witness.width<=1.5);
   if(arrows.length!==1||Math.abs(arrows[0].x-ops[0].x)<=.15*h||new Set([ops[0].sourceId,witness.sourceId,arrows[0].sourceId]).size!==3)continue;
   moves.push({from:start+1,to,glyphId:arrows[0].sourceId});
  }
  if(!moves.length||moves.length!==[...text.matchAll(/[=+−×÷≈≠≤≥∝]\u20d7\s*\p{L}/gu)].length||new Set(moves.map(m=>m.from)).size!==moves.length||new Set(moves.map(m=>m.to)).size!==moves.length)continue;
  const removed=new Set(moves.map(m=>m.from)),added=new Set(moves.map(m=>m.to));
  let offset=0;
  const corrected=runs.map(r=>({...r,text:r.text.split('').map(ch=>{const i=offset++;return removed.has(i)?'':ch+(added.has(i)?mark:'');}).join('')})).filter(r=>r.text);
  const next=corrected.map(r=>r.text).join('');
  if(compact(next)!==compact(text)||marks(next)!==marks(text)||orphan.test(next))continue;
  projections.set(block.id,{block:{...block,text:next,nativeTextRuns:corrected},moves,runs:corrected});
 }
 const counts=new Map<string,number>();for(const {moves} of projections.values())for(const m of moves)counts.set(m.glyphId,(counts.get(m.glyphId)??0)+1);
 const accepted=new Map([...projections].filter(([,v])=>v.moves.every(m=>counts.get(m.glyphId)===1)));
 const repairs=[...accepted.values()].reduce((n,v)=>n+v.moves.length,0);
 return repairs?{page:{...page,blocks:page.blocks.map(b=>accepted.get(b.id)?.block??b)},repairs}:{page,repairs:0};
}
