import {createOcrProjectPayload,type OcrProjectPayloadV1} from '@/core/ocr/ocrProjectCodec';
import {createLegacyUnverifiedCoverage,finalizeCoverageSnapshot} from '@/core/ocr/ocrCoverage';
import {ocrOutputIssue} from '@/core/ocr/ocrOutputPolicy';
import type {OcrAnyBlock,OcrDiagnostic,OcrDocumentResult,OcrPageResult} from '@/core/ocr/types';

/** Names are scoped to a donor occurrence, not to the filename or a page
 * number. Rewrite definition and reference IDs together. Geometry and text
 * are not changed. */
export function mergeWorkflowOcr(base:OcrProjectPayloadV1|undefined|null,donor:OcrProjectPayloadV1|undefined|null,fingerprint:string,namespace:string,warnings:string[]):OcrProjectPayloadV1|undefined{
  if(!base&&!donor)return undefined;
  const occupied=new Set<number>();
  for(const page of base?.result?.pages??[])occupied.add(page.pageIndex??page.pageNumber-1);
  for(const item of [...(base?.corrections??[]),...(base?.regions??[])])occupied.add(item.pageIndex);
  for(const item of base?.writerInsertionQueue.candidates??[])occupied.add(item.element.pageIndex);
  for(const index of base?.result?.coverage?.requestedPageIndexes??[])occupied.add(index);
  const allowed=(index:number)=>!occupied.has(index);
  const id=(value:string)=>namespace+':'+value;
  const optional=(value?:string)=>value===undefined?undefined:id(value);
  const diagnostic=(value:OcrDiagnostic):OcrDiagnostic=>({...value,pageId:undefined,targetId:optional(value.targetId),correctionId:optional(value.correctionId)});
  const block=(value:OcrAnyBlock):OcrAnyBlock=>({
    ...value,id:id(value.id),pageId:undefined,lineIds:value.lineIds?.map(id),wordIds:value.wordIds?.map(id),
    ...(value.rows?{rows:value.rows.map(row=>({...row,id:id(row.id),cells:row.cells.map(cell=>({...cell,id:id(cell.id)}))}))}:{})
  }) as OcrAnyBlock;
  const baseIssue=ocrOutputIssue(base?.result),donorIssue=ocrOutputIssue(donor?.result);
  if(baseIssue||donorIssue)warnings.push('An OCR source has unsupported recognition provenance; its original project remains available separately.');
  const left=baseIssue?null:base?.result;
  const right=donorIssue?null:donor?.result;
  const pages:OcrPageResult[]=(right?.pages??[]).filter(page=>allowed(page.pageIndex??page.pageNumber-1)).map(page=>{
    const pageIndex=page.pageIndex??page.pageNumber-1;
    return {...page,pageId:undefined,pageIndex,pageNumber:pageIndex+1,
      words:page.words?.map(word=>({...word,id:id(word.id),pageId:undefined,pageIndex,lineId:optional(word.lineId),blockId:optional(word.blockId)})),
      lines:page.lines?.map(line=>({...line,id:id(line.id),pageId:undefined,pageIndex,wordIds:line.wordIds.map(id),blockId:optional(line.blockId)})),
      blocks:page.blocks.map(value=>({...block(value),pageIndex})),diagnostics:page.diagnostics?.map(value=>({...diagnostic(value),pageIndex}))};
  });
  if(pages.length!==(right?.pages.length??0))warnings.push('Overlapping OCR page owners were retained from the destination; overlapping donor data remains in the original project.');
  let result:OcrDocumentResult|null=null;
  if(left||right){
    const seed=(left??right)!;
    const leftCoverage=left?(left.coverage??createLegacyUnverifiedCoverage(left)):undefined;
    const rightCoverage=right?(right.coverage??createLegacyUnverifiedCoverage(right)):undefined;
    const outcomes=[...(leftCoverage?.outcomes??[]),...(rightCoverage?.outcomes??[]).filter(value=>allowed(value.pageIndex))].map(value=>({...value,pageId:undefined}));
    const requested=[...new Set([...(leftCoverage?.requestedPageIndexes??[]),...(rightCoverage?.requestedPageIndexes??[]).filter(allowed)])].sort((a,b)=>a-b);
    const coverage=finalizeCoverageSnapshot({schemaVersion:1,documentFingerprint:fingerprint,revisionId:undefined,scope:'selected',requestedPageIndexes:requested,verified:(!leftCoverage||leftCoverage.verified)&&(!rightCoverage||rightCoverage.verified),verificationReason:(!leftCoverage||leftCoverage.verified)&&(!rightCoverage||rightCoverage.verified)?'verified':'page-set-changed',outcomes},{terminal:true});
    const diagnostics=[...(left?.diagnostics??[]),...(right?.diagnostics??[]).filter(value=>value.pageIndex===undefined||allowed(value.pageIndex)).map(diagnostic)];
    if(left&&right&&left.engineId!==right.engineId)diagnostics.push({level:'info',code:'OCR_FINAL_RESULT_MERGED',message:'Combined existing OCR sources: '+left.engineId+' and '+right.engineId+'. No new recognition performed.'});
    result={...seed,documentFingerprint:fingerprint,pages:[...(left?.pages??[]),...pages].sort((a,b)=>a.pageNumber-b.pageNumber),diagnostics,coverage};
  }
  return createOcrProjectPayload({documentFingerprint:fingerprint,result,
    corrections:[...(baseIssue?[]:base?.corrections??[]),...(donorIssue?[]:donor?.corrections??[]).filter(value=>allowed(value.pageIndex)).map(value=>({...value,id:id(value.id),targetId:id(value.targetId),pageId:undefined}))],
    regions:[...(base?.regions??[]),...(donor?.regions??[]).filter(value=>allowed(value.pageIndex)).map(value=>({...value,id:id(value.id),pageId:undefined}))],
    writerInsertionQueue:{candidates:[...(baseIssue?[]:base?.writerInsertionQueue.candidates??[]),...(donorIssue?[]:donor?.writerInsertionQueue.candidates??[]).filter(value=>allowed(value.element.pageIndex)).map(value=>({...value,id:id(value.id),element:{...value.element,id:id(value.element.id),pageId:undefined}}))]}});
}
