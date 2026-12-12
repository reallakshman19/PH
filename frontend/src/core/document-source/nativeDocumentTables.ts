import { OPS,type PDFDocumentProxy,type PDFPageProxy } from 'pdfjs-dist';
import { applyMeasuredNativeTableTypography } from './nativeTableGlyphReconciliation';
import type { PdfRect,OcrTableBlock,OcrAffineTransform } from '../ocr/types';
import { getCachedNativeEvidence,rememberNativeEvidence } from './nativeEvidenceCache';
import { nativeEvidenceExecution } from './nativeEvidenceExecution';
import { readNativePageTextContent } from './nativePageTextContent';
import { readNativePageOperators,nativePageImagePaint } from './nativePageOperators';
import { classifyNativeTextPaint } from './nativeTextVisibility';
import { readNativeSourceScene } from './nativeSourceScene';
import { applyNativeTableAppearance } from '../ocr/layout/nativeTableAppearance';
import { recoverPairedRowTables } from '../ocr/layout/pairedRowStructure';
import { readNativeFontTypography } from './nativeStandard14Typography';
import { nativeTableRuns } from './nativeTableRuns';
import { inspectNativeTableStructure,type NativeTableStructureRequest } from './nativeTableStructure';
import { runNativeEvidenceWorker } from './nativeEvidenceWorker';
import { raceWithAbort } from '../cancellation/operationCancellation';
import { extractScaleOneViewportTransform,projectRectWithAffineTransform } from '../ocr/ocrViewportGeometry';

export function nativeTableEvidenceKey(transform:OcrAffineTransform,imageBounds?:readonly PdfRect[]){return 'native-tables:'+JSON.stringify([transform,imageBounds??null]);}

/** Shared document table query. Same immutable page, measured raw runs,
 * source-scene worker and Table Pro topology across consumers. Non-native
 * sources keep their established OCR/text fallback. No raster allocation. */
export async function readNativeDocumentTables(page:PDFPageProxy,selection:PdfRect,signal:AbortSignal,document?:Pick<PDFDocumentProxy,'getData'>,verifiedImageRegions?:readonly PdfRect[]):Promise<OcrTableBlock[]>{
 const transform=extractScaleOneViewportTransform(page.getViewport({scale:1}));
 if(!transform)return [];
 // Mixed-page evidence is a separate policy, never a digital-only cache hit.
 const imageBounds=verifiedImageRegions?.map(region=>projectRectWithAffineTransform(region,transform));
 const key=nativeTableEvidenceKey(transform,imageBounds);
 const bounds=projectRectWithAffineTransform(selection,transform);
 let tables=getCachedNativeEvidence<OcrTableBlock[]>(page,key);
 if(!tables){
  const [text,operators]=await Promise.all([
   readNativePageTextContent(page,'raw',()=>page.getTextContent({disableNormalization:true}),signal,'read table text'),
   readNativePageOperators(page,'no-annotations',signal),
  ]);
  const paint=classifyNativeTextPaint(operators);
  const images=nativePageImagePaint(operators.fnArray);
  if(paint==='unsupported')return [];
  if(images.hasRasterImage&&(!images.oneBoxPerPaintPossible||!imageBounds?.length||imageBounds.length!==images.paintOperationCount||
    imageBounds.some(b=>![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.width<=0||b.height<=0)))return [];
  const words=nativeTableRuns(text.items,page.pageNumber-1,name=>readNativeFontTypography(page,name));
  if(!words.length)return [];
  // Acquire scene before scheduling structure work: nested scheduled reads
  // could otherwise deadlock at concurrency one. Share scene cancellation.
  const scene=await readNativeSourceScene(page,undefined,undefined,signal,{page,policy:'no-annotations',operators});
  tables=getCachedNativeEvidence<OcrTableBlock[]>(page,key)??await nativeEvidenceExecution.read(page,key,'interactive',async work=>{
   work.throwIfAborted();
   const run=(request:NativeTableStructureRequest)=>runNativeEvidenceWorker(()=>new Worker(new URL('./nativeTableStructure.worker.ts',import.meta.url),{type:'module'}),request,work,()=>inspectNativeTableStructure(request));
   const request={scene,transform,words,pageIndex:page.pageNumber-1,imageBounds};
   let structure=await run(request);
   // More painted text shows than extracted items is a cheap coalescence
   // hint, not proof of mixed sizes. Only native ruled-table pages take the
   // existing source-editor worker path; scanned/ordinary pages do not.
   const recoverMixedTypography=structure.tables.length>0&&operators.fnArray.filter(op=>op===OPS.showText||op===OPS.showSpacedText).length>words.length;
   if((structure.unresolved.length||recoverMixedTypography)&&document){
    try{const sourceBytes=await raceWithAbort(document.getData(),work,'read original bytes for ambiguous native glyph placement');structure=await run({...request,sourceBytes,recoverMixedTypography});}
    catch(error){work.throwIfAborted();void error;}
   }
   // An image intersecting a grid may contain missing cell readings. Leave
   // that grid on the existing raster reconciliation path.
   const ruledOwners=new Set(structure.tables.flatMap(table=>table.wordIds??[]));
   const paired=recoverPairedRowTables({words:words.filter(word=>!ruledOwners.has(word.id)),pageIndex:page.pageNumber-1,viewportTransform:transform}).map(table=>({
    ...table,rect:projectRectWithAffineTransform(table.rect,transform),bbox:projectRectWithAffineTransform(table.bbox??table.rect,transform),
    rows:table.rows.map(row=>({...row,cells:row.cells.map(cell=>({...cell,bbox:projectRectWithAffineTransform(cell.bbox,transform)}))})),
   }));
   const tolerance=Math.max(.25,Math.min(2,Math.min(scene.width,scene.height)*.003));
   const styled=[...structure.tables,...paired].map(table=>applyNativeTableAppearance(table,scene,tolerance,words,transform));
   const candidates=applyMeasuredNativeTableTypography(styled,words,structure.mixedTypography,transform);
   const found=images.hasRasterImage?candidates.filter(table=>{
    const b=table.bbox??table.rect;
    return !imageBounds!.some(i=>i.x<b.x+b.width&&i.x+i.width>b.x&&i.y<b.y+b.height&&i.y+i.height>b.y);
   }):candidates;
   const result=paint==='clipped'?found.map(table=>({...table,verificationStatus:'draft' as const,readingWarnings:[...(table.readingWarnings??[]),'Source clipping may affect native text visibility.']})):found;
   const cells=result.flatMap(table=>table.rows.flatMap(row=>row.cells));
   const chars=cells.reduce((sum,cell)=>sum+cell.text.length+cell.id.length+(cell.runs??[]).reduce((n,run)=>n+run.text.length+16,0)+(cell.sourceRunIds??[]).reduce((n,id)=>n+id.length,0),0);
   const items=cells.reduce((n,cell)=>n+1+(cell.runs?.length??0)+(cell.sourceRunIds?.length??0),0);
   work.throwIfAborted();
   if(!page.destroyed&&!structure.unresolved.length)rememberNativeEvidence(page,key,result,{items,chars,estimatedBytes:cells.length*256+items*64+chars*2});
   return result;
  },signal);
 }
 signal.throwIfAborted();
 const tol=Math.max(.25,Math.min(2,Math.min(page.getViewport({scale:1}).width,page.getViewport({scale:1}).height)*.003));
 return tables.filter(table=>{const r=table.bbox;return r&&r.x>=bounds.x-tol&&r.y>=bounds.y-tol
   &&r.x+r.width<=bounds.x+bounds.width+tol&&r.y+r.height<=bounds.y+bounds.height+tol;});
}
