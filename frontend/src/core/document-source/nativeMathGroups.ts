import type {OcrAnyBlock,OcrPageResult,OcrWord,PdfRect} from '../ocr/types';
import type {SourceScene,SourceScenePath} from '../cad-geometry/sourceScene';
import {projectRectWithAffineTransform} from '../ocr/ocrViewportGeometry';
import type {SourceMathAtom,SourceMathProjection} from './nativeMathProjection';
import {sourceMathLiteral} from './nativeMathProjection';

type Token={word:OcrWord;text:string;box:PdfRect};
type Fragment={block:OcrAnyBlock;box:PdfRect;baseline:number;size:number;tokens:Token[]};
type Group={owner:Fragment;members:Fragment[];atoms:SourceMathAtom[];label?:Token;ruleId?:string};
const compact=(s:string)=>s.replace(/[\s\u20d7]/gu,'');
const marks=(s:string)=>s.match(/\u20d7/gu)?.length??0;
const right=(r:PdfRect)=>r.x+r.width;
const bottom=(r:PdfRect)=>r.y+r.height;
const mid=(r:PdfRect)=>r.x+r.width/2;
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>=0&&r.height>0;
const symbol=(b:OcrAnyBlock)=>b.nativeTextRuns?.some(r=>/\b(?:symbol|opensymbol|math)\b/iu.test(r.fontFamily??'')&&/[=≈≠≤≥∝]/u.test(r.text));
const formula=(s:string)=>!!s.trim()&&s.length<=120&&!/[\n\t]/u.test(s)&&/^[\p{L}\p{N}\p{M}\p{Sm} .,%°·()/−+]+$/u.test(s)&&!/\p{L}{4,}/u.test(s.replace(/\b(?:sin|cos|tan|log|ln|exp|lim)\b/giu,''));
const label=(s:string)=>/^\(\d+\)$/u.test(s);
const simpleScript=(s:string)=>/^[\p{L}\p{N}]{1,4}$/u.test(s);
const baseLetter=(s:string)=>/^[\p{L}\p{N}]\u20d7?$/u.test(s);
const union=(rs:PdfRect[]):PdfRect=>{const x=Math.min(...rs.map(r=>r.x)),y=Math.min(...rs.map(r=>r.y));return{x,y,width:Math.max(...rs.map(right))-x,height:Math.max(...rs.map(bottom))-y};};
function fragments(page:OcrPageResult):Fragment[]{
 const transform=page.viewportTransform;
 if(!transform||page.geometryProvenance!=='pdf-user-space-v2')return [];
 const words=new Map<string,OcrWord[]>(),claims=new Map<string,number>(),lines=new Map<string,NonNullable<OcrPageResult['lines']>>();
 for(const w of page.words??[]){const a=words.get(w.id)??[];a.push(w);words.set(w.id,a);}
 for(const l of page.lines??[]){const a=lines.get(l.id)??[];a.push(l);lines.set(l.id,a);}
 for(const b of page.blocks)for(const id of new Set(b.wordIds??[]))claims.set(id,(claims.get(id)??0)+1);
 const index=page.pageIndex??page.pageNumber-1;
 return page.blocks.flatMap(block=>{
  const text=block.text??'',runs=block.nativeTextRuns;
  if(block.type!=='paragraph'||block.source!=='native-pdf'||!formula(text)||!runs?.length||runs.map(r=>r.text).join('')!==text||
   !block.wordIds?.length||new Set(block.wordIds).size!==block.wordIds.length||block.lineIds?.length!==1)return [];
  const l=lines.get(block.lineIds[0]);if(l?.length!==1||l[0].blockId!==block.id||l[0].pageIndex!==index||!l[0].nativeBaseline)return [];
  const n=l[0].nativeBaseline,[a,b,c,d,,f]=transform,[u,v]=n.axis,dx=a*u+c*v,dy=b*u+d*v,baseline=b*n.origin[0]+d*n.origin[1]+f;
  if(!Number.isFinite(baseline)||dx<=0||Math.abs(dy)>.05*dx)return [];
  const source=block.wordIds.map(id=>words.get(id));
  if(source.some((ws,i)=>ws?.length!==1||claims.get(block.wordIds![i])!==1||ws[0].blockId!==block.id||ws[0].lineId!==l[0].id||
   ws[0].source!=='native-pdf'||ws[0].pageIndex!==index||(page.pageId&&ws[0].pageId!==page.pageId)))return [];
  const raw=source.map(ws=>ws![0]);
  if(raw.map(w=>compact(w.text)).join('')!==compact(text)||raw.reduce((sum,w)=>sum+marks(w.text),0)!==marks(text))return [];
  // Each already-bound vector mark stays attached to its witnessed letter.
  // A mark preceding an operator/space is not reinterpreted here.
  const offsets=Array.from({length:text.length},(_,i)=>i).filter(i=>!/[\s\u20d7]/u.test(text[i]));
  let cursor=0;const tokens:Token[]=[];
  for(const word of raw){
   const literal=compact(word.text);if(!literal)continue;
   const start=offsets[cursor],last=offsets[cursor+literal.length-1];cursor+=literal.length;
   let end=last+1;while(text[end]==='\u20d7')end++;
   const value=text.slice(start,end),box=projectRectWithAffineTransform(word.bbox,transform);
   if(!valid(box)||box.width<=0||compact(value)!==literal)return [];
   tokens.push({word,text:value,box});
  }
  if(tokens.reduce((sum,t)=>sum+marks(t.text),0)!==marks(text)||tokens.some(t=>/^[^\p{L}]*\u20d7/u.test(t.text)))return [];
  const box=projectRectWithAffineTransform(block.rect,transform),size=Math.max(...runs.map(r=>r.fontSizePt??0));
  return valid(box)&&Number.isFinite(size)&&size>0&&tokens.length?[{block,box,baseline,size,tokens}]:[];
 });
}
export function hasNativeMathGroupCandidate(page:OcrPageResult):boolean{
 const candidates=fragments(page);
 return candidates.some(c=>symbol(c.block))&&candidates.some(c=>!/[=≈≠≤≥∝]/u.test(c.block.text??''));
}
function rectangle(path:SourceScenePath['subpaths'][number]):PdfRect|undefined{
 const ops=path.operations;
 if(ops.length!==5||ops[0].type!=='move'||ops[4].type!=='close'||ops.slice(1,4).some(o=>o.type!=='line'))return;
 const pts=ops.flatMap(o=>o.type==='move'||o.type==='line'?[o.point]:[]);
 const xs=[...new Set(pts.map(p=>p.x))],ys=[...new Set(pts.map(p=>p.y))];
 if(xs.length!==2||ys.length!==2||new Set(pts.map(p=>p.x+':'+p.y)).size!==4)return;
 if(pts.some((p,i)=>{const q=pts[(i+1)%4];return p.x!==q.x&&p.y!==q.y;}))return;
 const r={x:Math.min(...xs),y:Math.min(...ys),width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys)};
 return valid(r)&&r.width>0?r:undefined;
}
function fractionRule(path:SourceScenePath):PdfRect|undefined{
 if(!['fill','fill-even-odd'].includes(path.paintingOp)||path.subpaths.length!==1||!path.fillColor||
  /^#(?:fff|ffffff)$/i.test(path.fillColor)||(path.fillAlpha!==undefined&&path.fillAlpha<=0))return;
 const r=rectangle(path.subpaths[0]);if(!r||r.width/r.height<8)return;
 // The mathematical bar must be fully painted inside every known clip.
 if(path.clips?.some(c=>{const b=c.subpaths.length===1?rectangle(c.subpaths[0]):undefined;
  return !b||r.x<b.x||r.y<b.y||right(r)>right(b)||bottom(r)>bottom(b);}))return;
 return r;
}
function mathTokens(tokens:Token[]):{atoms:SourceMathAtom[];label?:Token}|undefined{
 const order=tokens.slice().sort((a,b)=>a.box.x-b.box.x),last=order.at(-1);
 const equationLabel=last&&label(last.text)?order.pop():undefined;
 if(order.some(t=>label(t.text)))return;
 const attached=new Map<Token,Token>(),scripts=new Set<Token>();
 for(const t of order){
  if(!simpleScript(t.text))continue;
  const bases=order.filter(b=>b!==t&&baseLetter(b.text)&&t.box.height/b.box.height>=.45&&t.box.height/b.box.height<.8&&
   t.box.x-right(b.box)>=-.12*b.box.height&&t.box.x-right(b.box)<=.4*b.box.height&&
   Math.abs(bottom(t.box)-bottom(b.box))>=.1*b.box.height&&Math.abs(bottom(t.box)-bottom(b.box))<=.7*b.box.height);
  if(bases.length>1)return;
  if(bases.length===1){if(attached.has(bases[0]))return;attached.set(bases[0],t);scripts.add(t);}
 }
 if(order.some(t=>attached.has(t)&&scripts.has(t)))return;
 const atoms:SourceMathAtom[]=[];
 for(const t of order){
  if(scripts.has(t))continue;
  const script=attached.get(t);
  atoms.push(script?{type:bottom(script.box)>bottom(t.box)?'sub':'super',base:t.text,script:script.text}:{type:'text',text:t.text});
 }
 return atoms.length?{atoms,label:equationLabel}:undefined;
}
const isTerm=(c:Fragment)=>!/[=≈≠≤≥∝]/u.test(c.block.text??'')&&!label(c.block.text??'')&&c.tokens.some(t=>/[\p{L}\p{N}]/u.test(t.text));
function attachDetached(row:Fragment[],available:Fragment[],size:number,baseline:number):Fragment[]{
 const tokens=row.flatMap(c=>c.tokens),extras:Fragment[]=[];
 for(const c of available){
  if(row.includes(c)||c.tokens.length!==1||c.size/size<.45||c.size/size>=.8)continue;
  const t=c.tokens[0];
  if(label(t.text)){
   if(!tokens.some(t=>label(t.text))&&Math.abs(c.baseline-baseline)<=.2*size&&c.box.x>=Math.max(...tokens.map(t=>right(t.box)))&&c.box.x-Math.max(...tokens.map(t=>right(t.box)))<=size*1.5)extras.push(c);
   continue;
  }
  if(simpleScript(t.text)&&tokens.some(b=>baseLetter(b.text)&&t.box.x-right(b.box)>=-.12*b.box.height&&t.box.x-right(b.box)<=.4*b.box.height&&
   Math.abs(bottom(t.box)-bottom(b.box))>=.1*b.box.height&&Math.abs(bottom(t.box)-bottom(b.box))<=.7*b.box.height))extras.push(c);
 }
 return extras;
}
function fractionGroup(rule:PdfRect,ruleId:string,cs:Fragment[]):Group|undefined{
 const cy=rule.y+rule.height/2;
 const candidates=cs.filter(c=>isTerm(c)&&rule.height<=c.size*.15&&Math.abs(mid(c.box)-mid(rule))<=Math.max(rule.width*.12,c.size*.15)&&c.box.x>=rule.x-c.size*.15&&right(c.box)<=right(rule)+c.size*.15);
 const above=candidates.filter(c=>cy-c.baseline>=.05*c.size&&cy-c.baseline<=.75*c.size);
 const below=candidates.filter(c=>c.baseline-cy>=.4*c.size&&c.baseline-cy<=1.5*c.size);
 if(above.length!==1||below.length!==1)return;
 const [num]=above,[den]=below,size=Math.max(num.size,den.size),baseline=(num.baseline+den.baseline)/2;
 if(Math.min(num.size,den.size)<size*.75)return;
 const row=cs.filter(c=>c!==num&&c!==den&&c.size>=size*.75&&c.size<=size*1.3&&Math.abs(c.baseline-baseline)<=size*.25&&
  c.box.x<right(rule)+size*6&&right(c.box)>rule.x-size*6&&
  c.tokens.every(t=>right(t.box)<=rule.x+size*.12||t.box.x>=right(rule)-size*.12));
 const left=row.filter(c=>c.tokens.some(t=>right(t.box)<=rule.x+size*.12));
 if(left.length!==1||row.length>2||!row.some(c=>symbol(c.block)))return;
 const owner=left[0],extras=attachDetached(row,cs.filter(c=>c!==num&&c!==den),size,baseline);
 const members=[...row,...extras,num,den];
 const tokens=[...row,...extras].flatMap(c=>c.tokens);
 const before=tokens.filter(t=>right(t.box)<=rule.x+size*.12),after=tokens.filter(t=>t.box.x>=right(rule)-size*.12);
 if(before.length+after.length!==tokens.length||!before.length||before.slice().sort((a,b)=>a.box.x-b.box.x).at(-1)?.text!=='=')return;
 if(rule.x-Math.max(...before.map(t=>right(t.box)))>size*.4)return;
 const trailing=after.filter(t=>!label(t.text));
 if(trailing.length&&(trailing.slice().sort((a,b)=>a.box.x-b.box.x)[0].text!=='='||Math.min(...trailing.map(t=>t.box.x))-right(rule)>size*.4))return;
 const lhs=mathTokens(before),rhs=after.length?mathTokens(after):undefined,numerator=mathTokens(num.tokens),denominator=mathTokens(den.tokens);
 if(!lhs||lhs.label||!numerator||numerator.label||!denominator||denominator.label)return;
 // A terminal number alone may label a fraction with no right-hand text.
 const onlyLabel=after.length===1&&label(after[0].text)?after[0]:undefined;
 if(after.length&&!rhs&&!onlyLabel)return;
 const atoms:SourceMathAtom[]=[...lhs.atoms,{type:'fraction',numerator:numerator.atoms,denominator:denominator.atoms},...(rhs?.atoms??[])];
 return {owner,members,atoms,label:rhs?.label??onlyLabel,ruleId};
}
/** Projection only: original stored page, source words, rules and corrections
 * remain untouched. Every grouped fragment has an exact current owner. */
export function projectNativeMathGroups(page:OcrPageResult,scene?:SourceScene){
 const cs=fragments(page),plans:Group[]=[];
 if(scene&&scene.pageNumber===(page.pageIndex??page.pageNumber-1)+1&&Math.abs(scene.width-(page.width??0))<.05&&Math.abs(scene.height-(page.height??0))<.05){
  for(const p of scene.paths){const r=fractionRule(p);if(r){const g=fractionGroup(r,p.id,cs);if(g)plans.push(g);}}
 }
 for(const owner of cs){
  if(!symbol(owner.block)||!/\u20d7/u.test(owner.block.text??'')||plans.some(p=>p.members.includes(owner)))continue;
  const extras=attachDetached([owner],cs,owner.size,owner.baseline).filter(c=>!label(c.tokens[0].text));
  if(!extras.length)continue;
  const result=mathTokens([owner,...extras].flatMap(c=>c.tokens));
  if(result&&result.atoms.some(a=>a.type==='sub'||a.type==='super'))plans.push({owner,members:[owner,...extras],...result});
 }
 const counts=new Map<string,number>();for(const p of plans)for(const m of p.members)counts.set(m.block.id,(counts.get(m.block.id)??0)+1);
 const accepted=plans.filter(p=>p.members.every(m=>counts.get(m.block.id)===1));
 const projections=new Map<string,SourceMathProjection>(),owners=new Map<string,string>(),replacements=new Map<string,OcrAnyBlock>(),emitted=new Set<string>();
 for(const p of accepted){
  const id=p.owner.block.id,atoms=p.atoms,text=atoms.map(sourceMathLiteral).join('');
  if(!text.split(/[=≈≠≤≥∝]/u).every(t=>/[\p{L}\p{N}]/u.test(t)))continue;
  const full=text+(p.label?' '+p.label.text:''),rect=union(p.members.map(m=>m.block.rect));
  const style=p.owner.block.nativeTextRuns?.find(r=>r.fontSizePt===p.owner.size&&r.fontFamily);
  const wordIds=p.members.flatMap(m=>m.block.wordIds??[]),lineIds=p.members.flatMap(m=>m.block.lineIds??[]);
  if(new Set(wordIds).size!==wordIds.length||new Set(lineIds).size!==lineIds.length)continue;
  replacements.set(id,{...p.owner.block,text:full,rect,bbox:rect,wordIds,lineIds,nativeTextRuns:[{...style,text,fontSizePt:p.owner.size},...(p.label?[{text:' '+p.label.text,fontSizePt:p.label.box.height}]:[])]});
  projections.set(id,{text:full,spans:[{start:0,end:text.length,atoms}]});
  for(const m of p.members)owners.set(m.block.id,id);
 }
 if(!projections.size)return {page,projections,ruleIds:[] as string[]};
 const blocks=page.blocks.flatMap(b=>{const id=owners.get(b.id);if(!id)return [b];if(emitted.has(id))return [];emitted.add(id);return [replacements.get(id)!];});
 return {page:{...page,blocks,words:page.words?.map(w=>owners.has(w.blockId??'')?{...w,blockId:owners.get(w.blockId!)}:w),lines:page.lines?.map(l=>owners.has(l.blockId??'')?{...l,blockId:owners.get(l.blockId!)}:l)},projections,ruleIds:accepted.flatMap(p=>p.ruleId&&projections.has(p.owner.block.id)?[p.ruleId]:[])};
}
