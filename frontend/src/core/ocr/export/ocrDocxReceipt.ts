import {computeFileHash} from '../../document/fileHash';
import {resolveOcrSourcePageIndex} from '../ocrPageSourceIndex';
import type {OcrDocumentResult} from '../types';
import type {OcrDocxSourceOptions} from './ocrDocxSourceImages';

/** Local, aggregate export provenance. Hash exact bytes, not a generated
 * identifier. Never serialize source literals, crops, or warning messages. */
export interface OcrDocxExportIdentity {runId:string;startedAt:string;durationMs:number;buildSha:string|null}
export async function createOcrDocxReceipt({result,source,output,partial,identity}:{
 result:OcrDocumentResult;source:OcrDocxSourceOptions;partial:boolean;identity?:OcrDocxExportIdentity;
 output:{bytes:Uint8Array;sourcePageCount:number;fatal:boolean;warnings:string[];diagnostics:readonly {level:string}[];blockResult?:{blocks:readonly {type:string;pageIndex?:number}[]}};
}){
 const [outputSha256,loadedSourceSha256,readingProjectionSha256]=await Promise.all([
  computeFileHash(output.bytes),
  source.pdfBytes&&!source.sourceFingerprintMismatch?computeFileHash(source.pdfBytes):Promise.resolve(null),
  computeFileHash(new TextEncoder().encode(JSON.stringify(result))),
 ]);
 return {
  schemaVersion:2,exportedAt:new Date().toISOString(),recognitionCreatedAt:result.createdAt,
  entryPoint:source.entryPoint??null,exportRunId:identity?.runId??null,buildSha:identity?.buildSha??null,
  startedAt:identity?.startedAt??null,exportDurationMs:identity?.durationMs??null,
  documentFingerprint:result.documentFingerprint,revisionId:result.coverage?.revisionId??null,
  engineId:result.engineId,profileId:result.profileId,loadedSourceSha256,outputSha256,
  readingProjectionSha256,outputBytes:output.bytes.length,sourcePageCount:output.sourcePageCount,partial:partial||output.fatal,
  settings:{layout:source.preserveSourcePageGeometry?'source-geometry':'editable-flow',
   reading:'visible-projection',reflowContinuedTables:!!source.reflowContinuedTables,
   continuationCaptionsOutsideTable:!!source.continuationCaptionsOutsideTable,
   deduplicateImageText:!!source.deduplicateImageText},
  pages:result.pages.map((page,ordinal)=>{
   const cells=page.blocks.flatMap(block=>block.type==='table'?(block.rows??[]).flatMap(row=>row.cells):[]);
   return {sourcePageIndex:resolveOcrSourcePageIndex(page,ordinal),status:page.status,
    cellCount:cells.length,nonemptyCellCount:cells.filter(c=>c.text.trim()).length,
    suppressedCellCount:cells.filter(c=>c.sourceVisibility==='suppressed').length,
    rasterRecoveredCellCount:cells.filter(c=>c.sourceVisibility==='raster-recovered').length,
    storedReferenceCount:page.nativeStoredReadingReferences?.length??0,visibleWordCount:page.words?.length??0};
  }),
  projection:output.blockResult?{
   blockCount:output.blockResult.blocks.length,
   tableCount:output.blockResult.blocks.filter(block=>block.type==='table').length,
   imageCount:output.blockResult.blocks.filter(block=>block.type==='image').length,
   logicalPageBreakCount:output.blockResult.blocks.filter(block=>block.type==='pageBreak').length,
  }:null,
  warningCount:output.warnings.length,diagnosticCounts:{info:output.diagnostics.filter(d=>d.level==='info').length,
   warning:output.diagnostics.filter(d=>d.level==='warning').length,error:output.diagnostics.filter(d=>d.level==='error').length},
 };
}
