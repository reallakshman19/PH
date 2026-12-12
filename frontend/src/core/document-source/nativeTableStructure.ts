import { reconstructTable } from '../../../packages/table-pro/src/reconstruction.js';
import { occupancy } from '../../../packages/table-pro/src/core.js';
import { nativeTableComponents,nativeTablesFromScene,type NativeTableStructureInput } from '../ocr/nativeTableFromGeometry';
import { projectRectWithAffineTransform } from '../ocr/ocrViewportGeometry';
import type { NativeTableRun } from './nativeTableRuns';
import { reconcileCrossCellGlyphs,measureNativeMixedGlyphSizes,type MeasuredMixedRun } from './nativeTableGlyphReconciliation';

export type NativeTableStructureRequest=Omit<NativeTableStructureInput,'words'> & {words:NativeTableRun[];sourceBytes?:Uint8Array;recoverMixedTypography?:boolean};
/** Existing topology kernel supplies physical owners; an internal axis inside
 * a merged header is not a cell boundary. Use only measured run overlap. */
export async function inspectNativeTableStructure(input:NativeTableStructureRequest){
 const {scene,transform}=input,{components,tolerance}=nativeTableComponents(scene,input.imageBounds);
 const crossing=new Set<string>();
 const words=input.words.map(word=>({word,box:projectRectWithAffineTransform(word.bbox,transform)}));
 const locate=(a:number[],v:number)=>a.findIndex((x,i)=>i<a.length-1&&v>=x&&v<a[i+1]);
 for(const component of components){
  const {region,lines}=component;
  const geometry=reconstructTable({region,lines,tolerance,mode:'ruled',tokens:[]});
  if(geometry.method!=='ruled')continue;
  const {grid}=occupancy(geometry.table),x=geometry.xBoundaries,y=geometry.yBoundaries;
  for(const {word,box} of words){
   const r=locate(y,box.y+box.height/2);
   if(r<0||box.x<x[0]-tolerance||box.x+box.width>x.at(-1)!+tolerance)continue;
   const epsilon=Math.min(tolerance,box.width*.1);
   const l=locate(x,Math.max(x[0]+1e-6,box.x+epsilon)),c=locate(x,Math.min(x.at(-1)!-1e-6,box.x+box.width-epsilon));
   if(l>=0&&c>=0&&grid[r][l]!==grid[r][c])crossing.add(word.id);
  }
 }
 let runs=input.words,unresolved=[...crossing];
 let mixedTypography:MeasuredMixedRun[]=[];
 if((crossing.size||input.recoverMixedTypography)&&input.sourceBytes){
  // Reuse the native editor's PDF content-stream interpreter and font
  // decoders. Load bytes only for an evidenced cross-cell ambiguity.
  try{
   const [{readExistingTextPageContentStreams},{readExistingTextScopedProgram}]=await Promise.all([
    import('../../adapters/pdf-text/PdfLibExistingTextContentStreams'),import('../existing-text/existingTextPageProgram'),
   ]);
   const source=await readExistingTextPageContentStreams(input.sourceBytes,input.pageIndex);
   const program=readExistingTextScopedProgram(source,undefined,true);
   if(program){
    const glyphs=program.shows.flatMap(s=>s.glyphs??[]);
    if(input.recoverMixedTypography)mixedTypography=measureNativeMixedGlyphSizes(input.words,glyphs,Math.hypot(transform[0],transform[1]));
    const resolved=reconcileCrossCellGlyphs(runs,crossing,glyphs);
    runs=resolved.runs;unresolved=resolved.unresolved;
   }
  }catch{/* Retain unsplit source run and report the remaining ambiguity. */}
 }
 const unresolvedSet=new Set(unresolved);
 const tables=nativeTablesFromScene({...input,words:runs,components,preserveDraft:true}).map(table=>{
  const count=(table.wordIds??[]).filter(id=>unresolvedSet.has(id)).length;
  return count?{...table,verificationStatus:'draft' as const,readingWarnings:[...(table.readingWarnings??[]),count+' cross-cell native text run(s) could not be split from measured source glyphs. Compare with the original or OCR.']}:table;
 });
 return {tables,unresolved,crossing:[...crossing],mixedTypography};
}
