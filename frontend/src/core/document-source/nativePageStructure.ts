import type { PDFPageProxy,PDFDocumentProxy } from 'pdfjs-dist';
import type { OcrPageResult,OcrTableBlock,OcrWord,PdfRect } from '../ocr/types';
import { readNativePageOperators } from './nativePageOperators';
import { classifyNativeTextPaint,hasLaterNativePaint,hasNonPaintingNativeText } from './nativeTextVisibility';
import { readNativePageTextContent } from './nativePageTextContent';
import { readCachedNativePageStructure,retainNativePageStructure } from './nativePageStructureCache';
import { readNativeDocumentTables,nativeTableEvidenceKey } from './nativeDocumentTables';
import { readNativeFontTypography } from './nativeStandard14Typography';
import { nativeTableRuns } from './nativeTableRuns';
import { convertTextContentToOcrPageResult } from '../ocr/ocrPdfSourceBridge';
import { readNativeSourceScene } from './nativeSourceScene';
import { applyNativeTableAppearance } from '../ocr/layout/nativeTableAppearance';
import { recoverCaptionedBorderlessTables } from './nativeCaptionedBorderlessTables';
import { buildNativeProseLayout } from './nativeProseLayout';
import { extractScaleOneViewportTransform,projectRectWithAffineTransform } from '../ocr/ocrViewportGeometry';
import { invertAffineMatrix } from '../cad-geometry/matrix';
import { sortPageBlocksInReadingOrder } from '../ocr/layout/readingOrderSorter';

/** Full-page projection of common native structure into the existing OCR
 * document contract. A table owns its original raw runs exactly once.
 * Existing prose extraction and reading order are reused, not a parallel
 * layout detector. Table cells are converted back to PDF user space once. */
export async function readNativePageStructure(page:PDFPageProxy,document:Pick<PDFDocumentProxy,'getData'>,signal:AbortSignal,verifiedImageRegions?:readonly PdfRect[]):Promise<OcrPageResult|undefined>{
 const viewport=page.getViewport({scale:1}),transform=extractScaleOneViewportTransform(viewport);
 if(!transform||page.view?.length!==4)return;
 signal.throwIfAborted();
 const tableKey=nativeTableEvidenceKey(transform,verifiedImageRegions?.map(region=>projectRectWithAffineTransform(region,transform)));
 const structureKey='native-page-structure:'+tableKey;
 if(!page.destroyed){const cached=readCachedNativePageStructure(page,structureKey);if(cached)return cached;}
 const inverse=invertAffineMatrix([...transform]);if(!inverse)return;
 const [x0,y0,x1,y1]=page.view,pageIndex=page.pageNumber-1;
 const rect={x:Math.min(x0,x1),y:Math.min(y0,y1),width:Math.abs(x1-x0),height:Math.abs(y1-y0)};
 const [content,tables,paintEvidence]=await Promise.all([
  readNativePageTextContent(page,'raw',()=>page.getTextContent({disableNormalization:true}),signal,'read native page structure text'),
  readNativeDocumentTables(page,rect,signal,document,verifiedImageRegions),
  readNativePageOperators(page,'no-annotations',signal).then(operators=>({paint:classifyNativeTextPaint(operators),laterPaint:hasLaterNativePaint(operators),nonPainting:hasNonPaintingNativeText(operators)})).catch(error=>{signal.throwIfAborted();void error;return {paint:'unsupported' as const,laterPaint:false,nonPainting:false};}),
 ]);
 signal.throwIfAborted();
 const owned=new Map<string,string>();
 for(const table of tables)for(const id of table.wordIds??[])owned.set(id,table.id);
 const fontEvidence=new Map<string,ReturnType<typeof readNativeFontTypography>>();
 const sourceRuns=nativeTableRuns(content.items,pageIndex,name=>{
  if(!name)return undefined;
  if(!fontEvidence.has(name))fontEvidence.set(name,readNativeFontTypography(page,name));
  return fontEvidence.get(name);
 });
 const tableWords:OcrWord[]=sourceRuns.filter(w=>owned.has(w.id)).map(w=>({
  id:w.id,pageIndex,text:w.text,normalizedText:w.normalizedText,confidence:w.confidence,bbox:w.bbox,source:'native-pdf',blockId:owned.get(w.id),
 }));
 const items=content.items.flatMap((item,index)=>'str' in item&&!owned.has('native-run-'+pageIndex+'-'+index)?[item]:[]);
 const measured=sourceRuns.filter(w=>!owned.has(w.id));
 // Unsupported nonempty source text remains on the established extraction
 // path, rather than silently disappearing from the new structure.
 const complete=measured.length===items.filter(item=>item.str.trim()).length;
 const tableBlocks:OcrTableBlock[]=tables.map(table=>({
  ...table,rect:projectRectWithAffineTransform(table.rect,inverse),
  bbox:projectRectWithAffineTransform(table.bbox??table.rect,inverse),
  rows:table.rows.map(row=>({...row,cells:row.cells.map(cell=>({...cell,bbox:projectRectWithAffineTransform(cell.bbox,inverse)}))})),
 }));
 const fallback=complete?undefined:convertTextContentToOcrPageResult({pageIndex,width:viewport.width,height:viewport.height,viewportTransform:transform,items});
 let prose=complete?buildNativeProseLayout(measured,tableBlocks,transform,pageIndex):{
  blocks:[...(fallback?.blocks??[]),...tableBlocks],lines:fallback?.lines??[],words:fallback?.words??[],
 };
 if(complete&&prose.blocks.some(block=>block.type==='caption')){
  let borderless=recoverCaptionedBorderlessTables(measured,prose.blocks,transform,pageIndex,viewport.width,viewport.height);
  if(borderless.length){
   // Same cached scene and appearance kernel used by ruled native tables.
   // Only copy measured cell appearance back; preserve PDF-space geometry.
   try{
    const scene=await readNativeSourceScene(page,undefined,undefined,signal);
    const tolerance=Math.max(.25,Math.min(2,Math.min(scene.width,scene.height)*.003));
    borderless=borderless.map(table=>{
     const display={...table,rect:projectRectWithAffineTransform(table.rect,transform),rows:table.rows.map(row=>({...row,cells:row.cells.map(cell=>({...cell,bbox:projectRectWithAffineTransform(cell.bbox,transform)}))}))};
     const styled=applyNativeTableAppearance(display,scene,tolerance,measured,transform);
     return {...table,rows:table.rows.map((row,r)=>({...row,cells:row.cells.map((cell,c)=>({...cell,sourceStyle:styled.rows[r].cells[c].sourceStyle}))}))};
    });
   }catch(error){signal.throwIfAborted();void error;}
   const owners=new Map<string,string>();for(const table of borderless)for(const id of table.wordIds??[])owners.set(id,table.id);
   tableWords.push(...measured.filter(w=>owners.has(w.id)).map(w=>({id:w.id,pageIndex,text:w.text,normalizedText:w.normalizedText,confidence:w.confidence,bbox:w.bbox,source:'native-pdf' as const,blockId:owners.get(w.id)})));
   tableBlocks.push(...borderless);
   prose=buildNativeProseLayout(measured.filter(w=>!owners.has(w.id)),tableBlocks,transform,pageIndex);
  }
 }
 const blocks=prose.blocks;
 const diagnostics=tableBlocks.flatMap(table=>(table.readingWarnings??[]).map(message=>({
  level:'warning' as const,code:'TABLE_EXTRACTION_PARTIAL' as const,pageIndex,targetId:table.id,message,
 })));
 if((paintEvidence.paint!=='visible'||paintEvidence.laterPaint)&&sourceRuns.length)diagnostics.push({level:'warning',code:'TABLE_EXTRACTION_PARTIAL',pageIndex,targetId:'native-paint-'+pageIndex,message:'Native text has clipping, unresolved paint or later-paint evidence. Stored readings may differ from visible appearance; review against the rendered source.'});
 if(paintEvidence.nonPainting&&sourceRuns.length)diagnostics.push({level:'warning',code:'TABLE_EXTRACTION_PARTIAL',pageIndex,targetId:'native-paint-nonpainting-'+pageIndex,message:'PDF has explicit non-painting text operators. Compare rendered raster readings; stored text is not proof of visible content.'});
 const result:OcrPageResult={pageIndex,pageNumber:pageIndex+1,width:viewport.width,height:viewport.height,viewportTransform:transform,
  geometryProvenance:'pdf-user-space-v2',pageType:verifiedImageRegions?.length?'mixed':'bornDigital',status:blocks.length?'success':'skipped',
  ...(verifiedImageRegions?.length?{sourceImageRegions:verifiedImageRegions.map(region=>({...region}))}:{}),
  words:[...prose.words,...tableWords],lines:prose.lines,blocks,diagnostics:[...(fallback?.diagnostics??[]),...diagnostics]};
 const structured=complete?{...result,structureReadingOrder:true}:sortPageBlocksInReadingOrder(result);
 signal.throwIfAborted();
 if(!page.destroyed&&complete)retainNativePageStructure(page,structureKey,tableKey,structured);
 return structured;
}
