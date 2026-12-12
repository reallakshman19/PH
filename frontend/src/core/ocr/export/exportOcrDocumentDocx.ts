import { throwIfAborted } from '../../cancellation/operationCancellation';
import { indexOcrSourcePages, sourcePageAlternativeText, sourceUnrepresentedText } from '../ocrPageSourceIndex';
import { inferRunningFurniture } from '../layout/runningFurniture';
import { createSourceBlockGeometryMeasurer } from '../layout/sourceBlockGeometry';
import { sortPageBlocksInReadingOrder } from '../layout/readingOrderSorter';
import { projectRectWithAffineTransform } from '../ocrViewportGeometry';
import { sourceDocxPageSetup } from './ocrDocxPageSetup';
import {projectScanAnalysisPage} from './scanAnalysisProjection';
import {collectOcrDocxMathGroups} from './ocrDocxMathGroups';
import {projectCaptionedMixedColumns} from './captionedMixedColumns';
import {projectSourceColumns} from './sourceColumnProjection';
import {projectRasterSourceColumns,orderRasterRegions} from './rasterColumnProjection';
import {reconcileRasterProse} from '../layout/rasterRegionModel';
import {projectRasterHeadings} from '../layout/rasterHeadingProjection';
import {associateDocxFigureCaptions} from './ocrDocxFigureCaptions';
import {sourceLeaderProjection} from './sourceLeaderProjection';
import {projectSourceCellInk} from './sourceCellInkProjection';
import {projectSourceMultilineCellOrigin} from './sourceMultilineCellOrigin';
import {projectSourceFlowFooter} from './sourceFlowFooter';
import {projectSourceFlowBlankCells} from './sourceFlowBlankCells';
import type { OcrDocumentResult } from '../types';
import { convertOcrDocumentToWriterElementsAsync } from '../ocrDocumentToWriterV2';
import { buildPhysicalExportEntries,formatCoverageMarker } from './ocrMarkdownProjection';
import { exportWriterDocx } from '../../writer-v2/export/writerDocxExporter';
import { collectOcrDocxSourceImages,type OcrDocxSourceOptions } from './ocrDocxSourceImages';

/** Projection only: existing document structure -> existing Writer -> DOCX.
 * Selected source pages are kept in physical order including blank pages.
 * Incomplete pages retain an explicit advisory note, not a fabricated reading. */
export async function exportOcrDocumentDocx(result:OcrDocumentResult,title?:string,options:OcrDocxSourceOptions={}){
 throwIfAborted(options.signal,'prepare Word source');
 const indexed=indexOcrSourcePages(result.pages);
 // Explicit physical indexes survive a filtered/reordered legacy result.
 const canonical={...result,pages:[...indexed.byIndex].map(([pageIndex,page])=>({...page,pageIndex}))};
 const visual=await collectOcrDocxSourceImages(canonical,options);
 // Image custody is resolved in original coordinates before selecting the
 // corrected analysis plane for text/table layout.
 const analysisPages=visual.result.pages.map(p=>options.sourceFingerprintMismatch?{...p,rasterNumericFractions:undefined}:p).map(projectScanAnalysisPage).map(reconcileRasterProse).map(projectRasterHeadings).map(orderRasterRegions);
 const correctedCount=analysisPages.filter((p,i)=>p!==visual.result.pages[i]).length;
 const grouped=await collectOcrDocxMathGroups({...visual.result,pages:analysisPages},options);
 const source={...visual,result:grouped.result,warnings:[...visual.warnings,...grouped.warnings]};
 throwIfAborted(options.signal,'project Word source');
 const entries=buildPhysicalExportEntries(canonical);
 const ordinal=new Map(entries.map((entry,index)=>[entry.sourcePageIndex,index]));
 const furniture=inferRunningFurniture(source.result.pages);
 const columnPlans=options.preserveSourcePageGeometry?projectSourceColumns(source.result.pages):new Map();
 if(options.preserveSourcePageGeometry)for(const page of source.result.pages){
  if(columnPlans.has(page))continue;
  const plan=projectCaptionedMixedColumns(page)??projectRasterSourceColumns(page,furniture.get(page));
  if(plan)columnPlans.set(page,plan);
 }
 for(const [page,plan] of columnPlans)furniture.set(page,plan);
 const layoutPages=source.result.pages.map(page=>{
  const f=furniture.get(page),remove=options.preserveSourcePageGeometry?f?.ids:f?.duplicateIds;
  const projected=remove?.size?{...page,blocks:page.blocks.filter(b=>!remove.has(b.id))}:page;
  return options.preserveSourcePageGeometry?projectSourceMultilineCellOrigin(projectSourceCellInk(projected)):projectSourceFlowBlankCells(projectSourceFlowFooter(projected,f));
 });
 const layoutOrderByIndex=new Map(layoutPages.map(page=>[page.pageIndex,sortPageBlocksInReadingOrder(page)]));
 const orderedImages=source.images.map(image=>{
  const index=layoutOrderByIndex.get(image.pageIndex)?.blocks.findIndex(b=>b.id===image.id);
  return index!==undefined&&index>=0?{...image,docxOrder:index}:image;
 });
 const sourceLeaderEntries=new Map(layoutPages.map(page=>[page.pageIndex??page.pageNumber-1,
  sourceLeaderProjection(page,options.preserveSourcePageGeometry?sourceDocxPageSetup(page):undefined)]));
 const conversion=await convertOcrDocumentToWriterElementsAsync({...source.result,pages:layoutPages},{continuationEvidence:result,reflowSourceParagraphs:!options.preserveSourcePageGeometry,sourceProjectionNamespace:'export',sourceLeaderEntries,sourceMathGroups:grouped.groups},options.signal);
 const elements=[...conversion.elements,...orderedImages].flatMap(element=>{
  const pageIndex=ordinal.get(element.pageIndex);
  return pageIndex===undefined?[]:[{...element,pageIndex}];
 });
 const warnings=[...(conversion.warnings??[]),...source.warnings];
 if(correctedCount)warnings.push(correctedCount+' scanned page(s) use measured rectified geometry for Word layout; original OCR source coordinates retained.');
 const leaderCount=[...sourceLeaderEntries.values()].reduce((n,entries)=>n+entries.size,0);
 if(leaderCount)warnings.push(leaderCount+' source leader entries reconstructed as editable right-aligned Word tabs. Original OCR remains unchanged.');
 if(indexed.duplicates.length)warnings.push('Duplicate physical OCR page records detected; equivalent records coalesced and conflicting readings retained as labelled recovery text where available.');
 if(entries.some(e=>(e.page?.pageType==='mixed'&&!e.page.sourceImageRegions?.length)||e.page?.pageType==='scanned'||e.page?.pageType==='imageHeavy'||e.page?.pageType==='engineeringDrawing'||e.page?.blocks.some(b=>b.type==='figure'))){
  warnings.push('Some source graphical content has no verified image footprint for automatic Word export. Retain the original PDF for those graphics.');
 }
 for(const [index,entry] of entries.entries()){
  const alternatives=indexed.alternatives.get(entry.sourcePageIndex)??[];
  for(const [ordinal,alternative] of alternatives.entries()){
   const message='Page '+entry.pageNumber+': conflicting source reading '+(ordinal+1)+' (review; not verified page content).';
   warnings.push(message+(alternative.sourceImageRegions?.length?' Alternate image placements require source review.':''));
   const reading=sourcePageAlternativeText(alternative);
   elements.push({id:'source-conflict-'+entry.sourcePageIndex+'-'+ordinal,documentFingerprint:result.documentFingerprint,pageIndex:index,
    type:'richTextBox',rect:{x:0,y:0,width:1,height:1},plainText:message+(reading?'\n'+reading:''),style:{zIndex:0},
    createdAt:result.createdAt,updatedAt:result.createdAt,locked:false,hidden:false});
  }
  // Words without physical evidence remain accessible as editable recovery
  // text, not invented positioned Writer overlays.
  const unlocated=entry.page?sourceUnrepresentedText(entry.page):[];
  if(unlocated.length){
   const timestamp=result.createdAt;
   const message='Page '+entry.pageNumber+': text without source coordinates or structured ownership (review placement).';
   warnings.push(message);
   elements.push({id:'source-unlocated-'+entry.sourcePageIndex,documentFingerprint:result.documentFingerprint,pageIndex:index,
    type:'richTextBox',rect:{x:0,y:0,width:1,height:1},plainText:message+'\n'+unlocated.join('\n'),style:{zIndex:0},createdAt:timestamp,updatedAt:timestamp,locked:false,hidden:false});
  }
  const marker=formatCoverageMarker(entry);
  if(!marker||entry.outcome?.status==='blank'||entry.page?.isBlankPage)continue;
  warnings.push(marker.replace(/^> /,''));
  // Preserve source coverage warning in the actual document, even if the
  // incomplete page has some editable content.
  const timestamp=result.createdAt;
  elements.push({id:'source-coverage-'+entry.sourcePageIndex,documentFingerprint:result.documentFingerprint,pageIndex:index,
   type:'richTextBox',rect:{x:0,y:0,width:1,height:1},plainText:marker.replace(/^> /,''),style:{zIndex:0},createdAt:timestamp,updatedAt:timestamp,locked:false,hidden:false});
 }
 const originalByIndex=new Map(source.result.pages.map(p=>[p.pageIndex,p]));
 const layoutByIndex=new Map(layoutPages.map(p=>[p.pageIndex,p]));
 const sourcePageSetups=options.preserveSourcePageGeometry?entries.map(entry=>{
  const sourcePage=originalByIndex.get(entry.sourcePageIndex);
  const page=layoutByIndex.get(entry.sourcePageIndex)??entry.page;
  const setup=sourceDocxPageSetup(page);
  if(!setup)return undefined;
  const furnitureSetup=sourcePage?furniture.get(sourcePage)?.setup:undefined;
  const footer=furnitureSetup?.sourceDocxFooter;
  // Reserve the measured footer band plus one line of clearance, not the
  // generic 72pt margin. Source body retains its original editable text.
  const marginBottom=footer&&footer.top>0&&footer.bottom<=setup.height&&footer.bottom>footer.top?
   setup.height-footer.top+(footer.fontSize??footer.bottom-footer.top):setup.marginBottom;
  return {...setup,...furnitureSetup,marginBottom};
 }):undefined;
 const orderedLayoutPages=layoutOrderByIndex;
 const geometryMeasurers=options.preserveSourcePageGeometry?new Map([...orderedLayoutPages].map(([index,page])=>[index,createSourceBlockGeometryMeasurer(page)])):undefined;
 const sourceRects=new Map(elements.flatMap(element=>{
  if(!options.preserveSourcePageGeometry&&element.type!=='imageBox')return [];
  const entry=entries[element.pageIndex],page=entry?.page;
  if(!page?.viewportTransform||element.id.startsWith('source-')&&element.type!=='imageBox')return [];
  const sourcePage=orderedLayoutPages.get(entry.sourcePageIndex);
  const sourceBlock=sourcePage?.blocks[element.docxOrder??-1];
  const measured=element.type==='imageBox'?(sourceBlock?.id===element.id?sourceBlock.rect:page.sourceImageRegions?.[Number(element.id.split(':').at(-1))]):sourceBlock?.rect;
  if(!measured)return [];
  const projected=projectRectWithAffineTransform(measured,page.viewportTransform);
  const rect=sourceBlock&&sourcePage&&element.type!=='imageBox'?(geometryMeasurers?.get(entry.sourcePageIndex)?.(sourceBlock,projected)??projected):projected;
  const column=columnPlans.get(originalByIndex.get(entry.sourcePageIndex))?.columns.get(sourceBlock?.id??'');
  return [[element.id,{...rect,...(column!==undefined?{sourceColumn:column}:{})}] as const];
 }));
 const furniturePages=[...furniture.values()].filter(f=>f.ids.size>0).length;
 if(options.preserveSourcePageGeometry&&furniturePages)warnings.push('Repeated page furniture reconstructed as editable Word headers and footers from '+furniturePages+' source pages.');
 const duplicateFurnitureCount=[...furniture.values()].reduce((count,item)=>count+item.duplicateIds.size,0);
 if(duplicateFurnitureCount)warnings.push(duplicateFurnitureCount+' coincident duplicate page-furniture reading(s) omitted from Word projection; original OCR evidence retained.');
 if(sourcePageSetups?.some(setup=>!setup))warnings.push('Some source sheet dimensions are unavailable or too small for existing Word margins; those pages use the current Word layout.');
 // Require the associated caption to remain the actual next projected block.
 for(const [index,page] of layoutOrderByIndex){
  for(const [id,caption] of associateDocxFigureCaptions(page,page.blocks,new Set(orderedImages.filter(image=>image.pageIndex===index).map(image=>image.id))))source.captionPairs.set(id,caption.id);
 }
 const sourceCaptionedImages=new Set<string>();
 for(const image of orderedImages){
  const page=layoutOrderByIndex.get(image.pageIndex);
  const captionId=source.captionPairs.get(image.id),next=page?.blocks[(image.docxOrder??-2)+1];
  if(captionId&&next?.id===captionId&&elements.some(e=>e.pageIndex===ordinal.get(image.pageIndex)&&e.docxOrder===(image.docxOrder??-2)+1))sourceCaptionedImages.add(image.id);
 }
 const output=await exportWriterDocx({elements,sourceCaptionedImages,assets:source.assets,title,sourcePageCount:entries.length||1,sourceFlowBoundaries:!options.preserveSourcePageGeometry,sourcePageSetups,sourceRects,sourceEquations:conversion.sourceEquations,sourceMathProjections:conversion.sourceMathProjections,sourceRepeatHeaders:conversion.sourceRepeatHeaders,sourceTableContinuations:options.reflowContinuedTables?conversion.sourceTableContinuations:undefined,sourceContinuationCaptionsOutsideTable:options.continuationCaptionsOutsideTable,signal:options.signal});
 if(options.reflowContinuedTables){
  const candidates=conversion.sourceTableContinuations?.length??0;
  if(options.continuationCaptionsOutsideTable&&output.joinedSourceContinuations)warnings.push('Continuation captions retained as editable paragraphs before the joined grid; their original mid-table positions are not preserved.');
  warnings.push('Continuous table export: '+(output.joinedSourceContinuations??0)+' of '+candidates+' explicit continuation(s) reflowed. Original captions and rows retained; physical page breaks inside joined tables are not preserved. Incompatible fragments remain separate.');
 }
 return {...output,sourcePageCount:entries.length,warnings};
}
