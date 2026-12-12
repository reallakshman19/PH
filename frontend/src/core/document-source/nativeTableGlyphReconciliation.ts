import type { ExistingTextSourceGlyph } from '../existing-text/pageSpaceTextWalker';
import type { NativeTableRun } from './nativeTableRuns';
import { nativeTableRuns } from './nativeTableRuns';
import type {OcrTableBlock,OcrAffineTransform,PdfRect} from '../ocr/types';
import {projectRectWithAffineTransform} from '../ocr/ocrViewportGeometry';
import {compactRuns,type TextRun} from '../../../packages/table-pro/src/content.js';

const compact=(text:string)=>text.replace(/\s+/gu,'');
/** Replace only a cross-cell run whose original source glyphs independently
 * account for all its non-space text and physical advance. No guessed
 * subdivisions, no font substitution, no silent loss of unresolved content. */
export function reconcileCrossCellGlyphs(words:readonly NativeTableRun[],crossing:ReadonlySet<string>,glyphs:readonly ExistingTextSourceGlyph[]){
 const unresolved:string[]=[];
 const runs=words.flatMap(word=>{
  if(!crossing.has(word.id))return [word];
  const {baseline:[x,y],axis:[u,v],height,advance}=word.nativeRun;
  const tolerance=Math.max(.25,height*.15);
  const candidates=glyphs.flatMap(g=>{
   const [a,b,c,d,gx,gy]=g.renderMatrix,axisLength=Math.hypot(a,b),h=Math.hypot(c,d);
   if(!axisLength||!h||!g.text||Math.abs(h-height)>tolerance||Math.abs((gx-x)*v-(gy-y)*u)>tolerance
     ||(a*u+b*v)/axisLength<.995)return [];
   const offset=(gx-x)*u+(gy-y)*v;
   return offset>=-tolerance&&offset+g.widthPt<=advance+tolerance&&offset<advance+tolerance?[{g,offset}]:[];
  }).sort((a,b)=>a.offset-b.offset);
  if(!candidates.length||compact(candidates.map(v=>v.g.text).join(''))!==compact(word.text)){
   unresolved.push(word.id);return [word];
  }
  let space=word.nativeRun.leadingSpace;
  const split:NativeTableRun[]=[];
  for(const {g} of candidates){
   if(!g.text.trim()){space=true;continue;}
   const item=nativeTableRuns([{str:g.text,transform:g.renderMatrix,width:g.widthPt}],word.pageIndex)[0];
   if(!item){unresolved.push(word.id);return [word];}
   split.push({...item,id:word.id+':glyph:'+g.sourceId,parentRunId:word.id,
     nativeRun:{...item.nativeRun,leadingSpace:space||item.nativeRun.leadingSpace}});
   space=item.nativeRun.trailingSpace;
  }
  if(split.length)split[split.length-1].nativeRun.trailingSpace||=word.nativeRun.trailingSpace;
  return split.length?split:[word];
 });
 return {runs,unresolved};
}

export interface MeasuredMixedRun {
 id:string; text:string; sizes:number[];
}
/** Match a complete existing source item, not a substring from a content
 * stream. Recover only physical size differences corroborated by literal,
 * baseline, direction, ordered non-overlapping glyphs and total advance.
 * The source editor's glyph program remains the sole content interpreter. */
export function measureNativeMixedGlyphSizes(words:readonly NativeTableRun[],glyphs:readonly ExistingTextSourceGlyph[],pointScale:number):MeasuredMixedRun[]{
 if(!Number.isFinite(pointScale)||pointScale<=0)return [];
 const tolerance=.25/pointScale;
 return words.flatMap(word=>{
  const {baseline:[x,y],axis:[u,v],advance}=word.nativeRun;
  if(!Number.isFinite(advance)||advance<=0||!word.text.trim()||Math.abs(Math.hypot(u,v)-1)>1e-6)return [];
  const candidates=glyphs.flatMap(g=>{
   const [a,b,c,d,gx,gy]=g.renderMatrix,h=Math.hypot(c,d),axis=Math.hypot(a,b);
   if(![a,b,c,d,gx,gy,g.widthPt].every(Number.isFinite)||!axis||!h||g.widthPt<=0||!g.text||
    (a*u+b*v)/axis<.995||Math.abs((gx-x)*v-(gy-y)*u)>tolerance)return [];
   const offset=(gx-x)*u+(gy-y)*v;
   return offset>=-tolerance&&offset+g.widthPt<=advance+tolerance&&offset<advance-tolerance/4?[{g,offset,h}]:[];
  }).sort((a,b)=>a.offset-b.offset);
  if(!candidates.length||new Set(candidates.map(r=>r.g.sourceId)).size!==candidates.length||
    Math.abs(candidates[0].offset)>tolerance||Math.abs(candidates.at(-1)!.offset+candidates.at(-1)!.g.widthPt-advance)>tolerance||
    candidates.some((r,i)=>i>0&&r.offset<candidates[i-1].offset+candidates[i-1].g.widthPt-tolerance)||
    compact(candidates.map(r=>r.g.text).join(''))!==compact(word.text))return [];
  const chars=candidates.flatMap(({g,h})=>Array.from(g.text).filter(c=>!/\s/u.test(c)).map(c=>({c,size:h*pointScale*4/3})));
  if(!chars.length||chars.some(c=>!Number.isFinite(c.size)||c.size<6||c.size>96)||Math.max(...chars.map(c=>c.size))-Math.min(...chars.map(c=>c.size))<=.05*4/3)return [];
  const sizes:number[]=[];let i=0,size=chars[0].size;
  for(const c of word.text){
   if(!/\s/u.test(c)){if(chars[i]?.c!==c)return [];size=chars[i++].size;}
   for(let k=0;k<c.length;k++)sizes.push(size);
  }
  return i===chars.length?[{id:word.id,text:word.text,sizes}]:[];
 });
}
const right=(r:PdfRect)=>r.x+r.width,bottom=(r:PdfRect)=>r.y+r.height;
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;

/** Retain rich measured sizes in the shared native table itself. The
 * existing style and inset contract carries verified multiline alignment.
 * Never change source text, grid topology, or raw word ownership. */
export function applyMeasuredNativeTableTypography(tables:readonly OcrTableBlock[],words:readonly NativeTableRun[],measured:readonly MeasuredMixedRun[],transform:OcrAffineTransform):OcrTableBlock[]{
 if(!measured.length)return [...tables];
 const byId=new Map<string,NativeTableRun>(),duplicate=new Set<string>(),claims=new Map<string,number>();
 for(const w of words){if(byId.has(w.id))duplicate.add(w.id);byId.set(w.id,w);}
 for(const t of tables)for(const row of t.rows)for(const cell of row.cells)for(const id of new Set(cell.sourceRunIds??[]))claims.set(id,(claims.get(id)??0)+1);
 const evidence=new Map<string,MeasuredMixedRun>();for(const m of measured){if(evidence.has(m.id))duplicate.add(m.id);evidence.set(m.id,m);}
 return tables.map(table=>{
  if(table.source!=='native-pdf')return table;
  let changed=false;
  const rows=table.rows.map(row=>({...row,cells:row.cells.map(cell=>{
   const ids=cell.sourceRunIds??[],style=cell.sourceStyle;
   if(!style||cell.sourceVisibility||!ids.some(id=>evidence.has(id))||new Set(ids).size!==ids.length||ids.some(id=>duplicate.has(id)||claims.get(id)!==1))return cell;
   const owned=ids.flatMap(id=>byId.get(id)??[]);
   if(owned.length!==ids.length||owned.some(w=>w.pageIndex!==table.pageIndex||w.source!=='native-pdf'))return cell;
   const original=cell.runs??[{text:cell.text}];
   if(original.map(r=>r.text).join('')!==cell.text||original.some(r=>r.script||r.size!==undefined))return cell;
   const sizes=new Map<number,number>();
   for(const id of ids){
    const m=evidence.get(id);if(!m)continue;
    const w=byId.get(id)!;
    const start=cell.text.indexOf(m.text);
    if(m.text!==w.text||start<0||start!==cell.text.lastIndexOf(m.text)||m.sizes.length!==m.text.length||
     m.sizes.some((s,i)=>!Number.isFinite(s)||s<6||s>96||sizes.has(start+i)))return cell;
    m.sizes.forEach((s,i)=>sizes.set(start+i,s));
   }
   if(!sizes.size)return cell;
   let appearance=style;
   // Size recovery alone is insufficient for a multiline cell whose
   // alignment was indeterminate. Prove its original common center.
   if(!style.alignment&&!style.sourceAlignment){
    const lines=cell.text.split('\n'),box=cell.bbox,top=style.borders?.top,base=style.borders?.bottom;
    if(cell.rowSpan&&cell.rowSpan>1||lines.length<2||lines.some(l=>!l.trim())||!valid(box)||!top||!base||top.style==='none'||base.style==='none'||!Number.isFinite(top.width)||!Number.isFinite(base.width)||top.width!<=0||base.width!<=0)return cell;
    const tol=Math.max(top.width!,base.width!),runs=owned.map(w=>({text:w.text,box:projectRectWithAffineTransform(w.bbox,transform)})).sort((a,b)=>a.box.y-b.box.y||a.box.x-b.box.x);
    if(runs.some(({box:r})=>!valid(r)||r.x<box.x||right(r)>right(box)||r.y+r.height/2<box.y||r.y+r.height/2>bottom(box)))return cell;
    const bands:typeof runs[]=[];
    for(const r of runs){const last=bands.at(-1);if(last&&Math.max(...last.map(x=>x.box.y),r.box.y)<Math.min(...last.map(x=>bottom(x.box)),bottom(r.box)))last.push(r);else bands.push([r]);}
    if(bands.length!==lines.length||bands.some((band,i)=>compact(band.sort((a,b)=>a.box.x-b.box.x).map(r=>r.text).join(''))!==compact(lines[i])))return cell;
    const starts=bands.map(b=>b[0].box.x),ends=bands.map(b=>Math.max(...b.map(r=>right(r.box))));
    const centers=starts.map((x,i)=>(x+ends[i])/2),widths=starts.map((x,i)=>ends[i]-x);
    if(Math.max(...centers)-Math.min(...centers)>tol||Math.max(...widths)-Math.min(...widths)<=tol)return cell;
    const offset=(Math.min(...centers)+Math.max(...centers))/2-(box.x+box.width/2);
    const left=Math.max(0,2*offset),rightInset=Math.max(0,-2*offset);
    if(Math.max(...widths)>box.width-left-rightInset+tol)return cell;
    appearance={...style,sourceAlignment:'center',sourceInsets:{...style.sourceInsets,left,right:rightInset}};
   }
   let at=0;const runs:TextRun[]=[];
   for(const run of original)for(const text of run.text){
    const size=sizes.get(at);runs.push({...run,text,...(size!==undefined?{size}:{})});at+=text.length;
   }
   changed=true;return {...cell,runs:compactRuns(runs),sourceStyle:appearance};
  })}));
  return changed?{...table,rows}:table;
 });
}
