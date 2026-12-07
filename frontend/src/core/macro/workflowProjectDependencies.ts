import {v4 as uuidv4} from 'uuid';
import {mergeWorkflowOcr} from './workflowOcrMerge';
import {mergeEngineeringData,mergeV3Archives,remapV3Archive} from './workflowEngineeringTransfer';
import {createOcrProjectPayload,type OcrProjectPayloadV1} from '@/core/ocr/ocrProjectCodec';
import {finalizeCoverageSnapshot} from '@/core/ocr/ocrCoverage';
import type {EngineeringData} from '@/core/engineering-workspace/projectCodec';
import type {EngineeringProjectArchive} from '@/core/engineering-v3/projectArchive';
import type {OcrPageResult} from '@/core/ocr/types';
export interface WorkflowProjectDependencies {
  fingerprint:string;
  ocrProject?:OcrProjectPayloadV1|null;
  engineering?:EngineeringData;
  engineeringV3?:EngineeringProjectArchive;
  warnings?:string[];
}
/** Each donor occurrence has its own identities. Import all compatible
 * page-local dependencies rather than retaining only the first source. */
export function mergeWorkflowProjects(base:WorkflowProjectDependencies|undefined,donor:WorkflowProjectDependencies|undefined):WorkflowProjectDependencies|undefined{
  if(!donor)return base;if(!base)return donor;
  const warnings=[...(base.warnings??[]),...(donor.warnings??[])];
  const namespace=uuidv4();
  const ids=new Map<string,string>();
  const id=(value:string)=>{let next=ids.get(value);if(!next){next=uuidv4();ids.set(value,next);}return next;};
  const ocrProject=mergeWorkflowOcr(base.ocrProject,donor.ocrProject,base.fingerprint,namespace,warnings);
  const engineering=mergeEngineeringData(base.engineering,donor.engineering,id,warnings);
  // Keep region identities aligned across the legacy region store and V3.
  const engineeringV3=mergeV3Archives(base.engineeringV3,donor.engineeringV3,base.fingerprint,id,warnings);
  return {...base,ocrProject,engineering,engineeringV3,warnings:[...new Set(warnings)]};
}
export function hasWorkflowProject(project?:WorkflowProjectDependencies):boolean{
  return !!(project?.ocrProject||project?.engineering||project?.engineeringV3);
}
/** Page-local OCR geometry is unrotated PDF space. Rebind all owner fields,
 * keeping word/line/block IDs and references together on one surviving page.
 * Duplicate occurrences do not reuse OCR IDs: the original remains intact. */
export function remapWorkflowProject(project:WorkflowProjectDependencies|undefined,indexFor:(old:number)=>number|undefined,identity=false):WorkflowProjectDependencies|undefined{
  if(!project||identity)return project;
  const warnings=[...(project.warnings??[])];
  const ocr=project.ocrProject;
  const mapOwned=<T extends {pageIndex:number;pageId?:string}>(items:readonly T[])=>items.flatMap(item=>{
    const pageIndex=indexFor(item.pageIndex);return pageIndex===undefined?[]:[{...item,pageIndex,pageId:undefined}];
  });
  let ocrProject:OcrProjectPayloadV1|null|undefined;
  if(ocr){
    const result=ocr.result;
    const pages:OcrPageResult[]=result?.pages.flatMap(page=>{
      const pageIndex=indexFor(page.pageIndex??page.pageNumber-1);if(pageIndex===undefined)return [];
      const owner={pageIndex,pageId:undefined};
      return [{...page,...owner,pageNumber:pageIndex+1,words:page.words?.map(word=>({...word,...owner})),lines:page.lines?.map(line=>({...line,...owner})),blocks:page.blocks.map(block=>({...block,...owner})),diagnostics:page.diagnostics?.map(diagnostic=>({...diagnostic,...owner}))}];
    }).sort((a,b)=>(a.pageIndex??0)-(b.pageIndex??0))??[];
    const prior=result?.coverage;
    const outcomes=prior?.outcomes.flatMap(outcome=>{const pageIndex=indexFor(outcome.pageIndex);return pageIndex===undefined?[]:[{...outcome,pageIndex,pageNumber:pageIndex+1,pageId:undefined}];})??[];
    const coverage=prior?finalizeCoverageSnapshot({...prior,revisionId:undefined,scope:'selected',requestedPageIndexes:prior.requestedPageIndexes.flatMap(index=>{const next=indexFor(index);return next===undefined?[]:[next];}).sort((a,b)=>a-b),requestedPageIds:undefined,outcomes},{terminal:true}):undefined;
    const diagnostics=result?.diagnostics.flatMap(diagnostic=>{if(diagnostic.pageIndex===undefined)return [{...diagnostic,pageId:undefined}];const pageIndex=indexFor(diagnostic.pageIndex);return pageIndex===undefined?[]:[{...diagnostic,pageIndex,pageId:undefined}];})??[];
    ocrProject=createOcrProjectPayload({documentFingerprint:project.fingerprint,result:result?{...result,pages,diagnostics,coverage}:null,corrections:mapOwned(ocr.corrections),regions:mapOwned(ocr.regions),writerInsertionQueue:{candidates:ocr.writerInsertionQueue.candidates.flatMap(candidate=>{
      const element=candidate.element;const pageIndex=indexFor(element.pageIndex);
      if(pageIndex===undefined||element.pdfFlowSlots?.length||element.pdfFlowBasis||element.assetIds?.length||element.imageAssetId)return [];
      return [{...candidate,element:{...element,pageIndex,pageId:undefined}}];
    })}});
    if(ocr.writerInsertionQueue.candidates.length!==ocrProject.writerInsertionQueue.candidates.length)warnings.push('Some OCR insertion candidates remain only in the full source project.');
  }
  const engineering=project.engineering;
  let mappedEngineering:EngineeringData|undefined;
  if(engineering){
    const regions=engineering.regions?.flatMap(region=>{const index=indexFor(region.pageNumber-1);return index===undefined?[]:[{...region,pageNumber:index+1,pageId:undefined}];});
    const regionIds=new Set(regions?.map(region=>region.id));
    const groups=engineering.recognitionGroups?.filter(group=>group.primaryRegionIds.every(id=>regionIds.has(id))&&group.relatedRegions.every(relation=>regionIds.has(relation.regionId)));
    const groupIds=new Set(groups?.map(group=>group.id));
    mappedEngineering={
      objects:engineering.objects.flatMap(item=>{const index=indexFor(item.pageNumber-1);return index===undefined?[]:[{...item,pageNumber:index+1,pageId:undefined}];}),
      calibrations:Object.fromEntries(Object.entries(engineering.calibrations).flatMap(([page,calibration])=>{const index=indexFor(Number(page)-1);return index===undefined?[]:[[index+1,calibration]];})),
      regions:regions?.map(region=>{const recognition=region.recognition;if(!recognition)return region;return {...region,recognition:{...recognition,groupId:recognition.groupId&&groupIds.has(recognition.groupId)?recognition.groupId:undefined,relatedRegionIds:recognition.relatedRegionIds?.filter(id=>regionIds.has(id)),parentRegionId:recognition.parentRegionId&&regionIds.has(recognition.parentRegionId)?recognition.parentRegionId:undefined}};}),recognitionGroups:groups,
    };
    if((engineering.recognitionGroups?.length??0)!==(mappedEngineering.recognitionGroups?.length??0))warnings.push('Cross-page engineering groups remain in the full source project.');
  }
  const engineeringV3=remapV3Archive(project.engineeringV3,project.fingerprint,indexFor,warnings);
  return {fingerprint:project.fingerprint,ocrProject,engineering:mappedEngineering,engineeringV3,warnings:[...new Set(warnings)]};
}
