import type { ExistingTextSourceGlyph } from '../existing-text/pageSpaceTextWalker';
import type { NativeTableRun } from './nativeTableRuns';
import { nativeTableRuns } from './nativeTableRuns';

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
