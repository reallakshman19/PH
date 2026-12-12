import { OPS } from 'pdfjs-dist';
import { extractVectorsFromOperatorList } from '../cad-geometry/pdfOperatorVectorExtractor';
import type { SourceScene } from '../cad-geometry/sourceScene';
import { nativeRulingSegments } from './tables/nativeRulingProjection';
import { projectRectWithAffineTransform } from './ocrViewportGeometry';
import { reconstructTable, type SourceLine } from '../../../packages/table-pro/src/reconstruction.js';
import { partitionRuledComponents,type RuledComponent } from '../../../packages/table-pro/src/ruledComponents.js';
import { composeMeasuredCell,type MeasuredCellRun } from '../../../packages/table-pro/src/nativeCellContent.js';
import type { NativeTableRun } from '../document-source/nativeTableRuns';
import { occupancy } from '../../../packages/table-pro/src/core.js';
import { imageFreeRuledBands } from './tables/imageFreeRuledBands';
import { ruleCoverage, hasStraightRuleEvidence, isBoundedStraightRuleGrid } from './tables/ocrStraightRuleGeometry';
import type { OcrAffineTransform,OcrTableBlock,OcrWord,PdfRect } from './types';

/** Adapt existing PDF vector extraction and existing Table Pro reconstruction.
 * No new PDF parser or OCR recognition. Only use a ruled result that retains
 * every available word. Otherwise the existing OCR fallback remains usable. */
export function nativeTableFromGeometry(input:{
  operators:{fnArray:readonly number[];argsArray:readonly unknown[]};
  transform:OcrAffineTransform;rect:PdfRect;words:readonly OcrWord[];pageIndex:number;
}):OcrTableBlock|undefined{
  const region=projectRectWithAffineTransform(input.rect,input.transform);
  const {geometry}=extractVectorsFromOperatorList({...input.operators,ops:OPS as unknown as Record<string,number>},{
    pageNumber:input.pageIndex+1,viewportTransform:[...input.transform],
    extractOptions:{pathsOnly:true},
  });
  const lines=nativeRulingSegments(geometry.paths,region);
  return ruledTableFromGeometry({region,lines,transform:input.transform,words:input.words,pageIndex:input.pageIndex,source:'native-pdf'});
}

/** Production region recognition consumes the same painted scene as CAD.
 * Retain the synchronous operator adapter for explicit-buffer callers/tests. */
export function nativeTableFromScene(input:{scene:SourceScene;transform:OcrAffineTransform;words:readonly OcrWord[];pageIndex:number;preferNative?:boolean}):OcrTableBlock|undefined{
  const {scene,transform,words,pageIndex}=input;
  return ruledTableFromGeometry({region:scene.region,lines:nativeRulingSegments(scene.paths,scene.region),transform,words,pageIndex,source:'native-pdf',preferNative:input.preferNative});
}

/** Discover disconnected physical grids independently. Selection limits
 * returned entities, not the identity or topology of a complete table. */
export interface NativeTableStructureInput {scene:SourceScene;transform:OcrAffineTransform;words:readonly OcrWord[];pageIndex:number;selection?:PdfRect;components?:RuledComponent[];preserveDraft?:boolean;imageBounds?:readonly PdfRect[]}
export function nativeTableComponents(scene:SourceScene,imageBounds:readonly PdfRect[]=[]){
 const tolerance=Math.max(.25,Math.min(2,Math.min(scene.width,scene.height)*.003));
 const components=partitionRuledComponents(nativeRulingSegments(scene.paths,scene.region),tolerance);
 return {tolerance,components:imageFreeRuledBands(components,imageBounds,tolerance)};
}
export function nativeTablesFromScene(input:NativeTableStructureInput):OcrTableBlock[]{
 const {scene,transform,words,pageIndex}=input;
 const tolerance=Math.max(.25,Math.min(2,Math.min(scene.width,scene.height)*.003));
 const components=input.components??nativeTableComponents(scene,input.imageBounds).components;
 const within=(outer:PdfRect,inner:PdfRect)=>inner.x>=outer.x-tolerance&&inner.y>=outer.y-tolerance
  &&inner.x+inner.width<=outer.x+outer.width+tolerance&&inner.y+inner.height<=outer.y+outer.height+tolerance;
 const projected=words.map(word=>({word,box:projectRectWithAffineTransform(word.bbox,transform)}));
 const tables:OcrTableBlock[]=[];
 for(const component of components){
  const {region,lines}=component;
  if(input.selection&&!within(input.selection,region))continue;
  const selected=projected.filter(({box})=>{
   const x=box.x+box.width/2,y=box.y+box.height/2;
   return x>=region.x&&x<=region.x+region.width&&y>=region.y&&y<=region.y+region.height;
  });
  if(!selected.length||selected.some(({word,box})=>!within(region,box)||/[\uFFFD\uE000-\uF8FF]/u.test(word.text)))continue;
  const table=ruledTableFromGeometry({region,lines,transform,words:selected.map(v=>v.word),pageIndex,source:'native-pdf',tolerance,preferNative:true,preserveDraft:input.preserveDraft});
  if(table)tables.push(table);
 }
 // Do not assign the same run to multiple overlapping candidate grids.
 const counts=new Map<string,number>();
 for(const table of tables)for(const id of table.wordIds??[])counts.set(id,(counts.get(id)??0)+1);
 return tables.filter(table=>(table.wordIds??[]).every(id=>counts.get(id)===1));
}

/** Same Table Pro cell ownership/import for native paths and a photographed
 * straight grid. The raster variant has additional topology checks because
 * ordinary ink can be mistaken for a line. All available tokens must survive. */
export function ruledTableFromGeometry(input:{
  region:PdfRect; lines:SourceLine[]; transform:OcrAffineTransform; words:readonly OcrWord[]; pageIndex:number;
  source:'native-pdf'|'ocr-straight-rules'; tolerance?:number; preferNative?:boolean; preserveDraft?:boolean;
}):OcrTableBlock|undefined{
  const {region,lines}=input;
  const tolerance=input.tolerance??(input.preferNative?Math.max(.25,Math.min(2,Math.min(region.width,region.height)*.003)):undefined);
  const raster=input.source==='ocr-straight-rules';
  // Raster rules establish physical topology independently of recognition coverage.
  // A zero/low-reading draft is still editable; native admission is unchanged.
  if(lines.length<4||(!raster&&!input.words.length)||(raster&&(!tolerance||!isBoundedStraightRuleGrid(lines,tolerance))))return;
  const result=reconstructTable({region,lines,tolerance,mode:'ruled',tokens:input.words.map(word=>({
    ...projectRectWithAffineTransform(word.bbox,input.transform),text:word.text,id:word.id,confidence:word.confidence,
  }))});
  if(result.method!=='ruled'||result.assignments.length!==input.words.length)return;
  const {grid,bounds}=occupancy(result.table),x=result.xBoundaries,y=result.yBoundaries;
  if(x.length<3||y.length<3)return;
  if(raster&&(!tolerance||result.warnings.some(w=>w.includes('ambiguous merge group'))
    ||!hasStraightRuleEvidence(lines,x,y,region,tolerance)))return;
  // Choose the native reading first only for a coherent, unambiguous grid.
  // Otherwise the existing OCR/review path remains available, not disabled.
  if(input.preferNative&&(!tolerance||(!input.preserveDraft&&result.warnings.length)||(!hasStraightRuleEvidence(lines,x,y,region,tolerance)&&!hasNativeCellRuleEvidence(lines,x,y,[...bounds.values()],tolerance))))return;
  const confidenceByCell=new Map<string,number>();
  const sourceRunsByCell=new Map<string,string[]>();
  const measuredByCell=new Map<string,MeasuredCellRun[]>();
  const [a,b,c,d,e,f]=input.transform;
  for(const {cellId,tokenIndex} of result.assignments){
    confidenceByCell.set(cellId,Math.min(confidenceByCell.get(cellId)??1,input.words[tokenIndex].confidence));
    const word=input.words[tokenIndex];
    const ids=sourceRunsByCell.get(cellId)??[];ids.push(word.id);sourceRunsByCell.set(cellId,ids);
    const n=(word as Partial<NativeTableRun>).nativeRun;
    if(n&&Math.abs(b*n.axis[0]+d*n.axis[1])<=.05*Math.abs(a*n.axis[0]+c*n.axis[1])&&a*n.axis[0]+c*n.axis[1]>0){
      const box=projectRectWithAffineTransform(word.bbox,input.transform);
      const m=measuredByCell.get(cellId)??[];
      m.push({text:word.text,x:a*n.baseline[0]+c*n.baseline[1]+e,width:box.width,baseline:b*n.baseline[0]+d*n.baseline[1]+f,fontHeight:box.height,leadingSpace:n.leadingSpace,trailingSpace:n.trailingSpace});
      measuredByCell.set(cellId,m);
    }
  }
  const stableId=(raster?'ocr-straight-rules-table-':'native-table-')+input.pageIndex+':'+[x[0],y[0],x.at(-1)!,y.at(-1)!].map(n=>n.toFixed(3)).join(':');
  const rows=result.table.rows.map((_,r)=>({id:stableId+':r'+r,cells:result.table.columns.flatMap((_,c)=>{
    const id=grid[r][c]!,b=bounds.get(id)!;
    if(b.r0!==r||b.c0!==c)return [];
    const measured=measuredByCell.get(id);
    const rich=measured?.length&&measured.length===sourceRunsByCell.get(id)?.length?composeMeasuredCell(measured):undefined;
    return [{id:stableId+':r'+r+':c'+c,text:rich?.text??result.table.cells[id].text,...(rich?{runs:rich.runs}:{}),confidence:confidenceByCell.get(id)??(raster?0:1),
      ...(input.source==='native-pdf'?{sourceRunIds:sourceRunsByCell.get(id)??[]}:{wordIds:sourceRunsByCell.get(id)??[]}),
      rowSpan:b.r1-b.r0+1,colSpan:b.c1-b.c0+1,
      bbox:{x:x[c],y:y[r],width:x[b.c1+1]-x[c],height:y[b.r1+1]-y[r]}}];
  })}));
  return {id:stableId,type:'table',pageIndex:input.pageIndex,rect:{x:x[0],y:y[0],width:x.at(-1)!-x[0],height:y.at(-1)!-y[0]},bbox:{x:x[0],y:y[0],width:x.at(-1)!-x[0],height:y.at(-1)!-y[0]},rows,
    wordIds:[...new Set(input.words.map(w=>(w as Partial<NativeTableRun>).parentRunId??w.id))],source:input.source,
    ...(result.warnings.length?{readingWarnings:result.warnings}:{}),verificationStatus:raster||result.warnings.length?'draft':undefined};
}

/** Multi-section forms have short internal rules (e.g. a revision or serial
 * number lane) that should not be judged by total form height. Validate the
 * actual perimeter of each reconstructed master cell instead. */
function hasNativeCellRuleEvidence(lines:readonly SourceLine[],x:number[],y:number[],cells:readonly {r0:number;r1:number;c0:number;c1:number}[],tolerance:number){
 if(!cells.length||x.length<3||y.length<3)return false;
 const covered=(horizontal:boolean,at:number,start:number,end:number)=>ruleCoverage(lines,horizontal,at,start,end,tolerance)>=.75;
 return cells.every(c=>{
  const l=x[c.c0],r=x[c.c1+1],t=y[c.r0],b=y[c.r1+1];
  return [l,r,t,b].every(Number.isFinite)&&r>l&&b>t&&covered(true,t,l,r)&&covered(true,b,l,r)&&covered(false,l,t,b)&&covered(false,r,t,b);
 });
}
