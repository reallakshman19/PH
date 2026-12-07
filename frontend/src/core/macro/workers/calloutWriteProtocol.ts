import type {PdfEditAdapter} from '@/adapters/pdf-edit/PdfEditAdapter';
export type CalloutOps=Parameters<typeof PdfEditAdapter.drawProfessionalCallouts>[1];
export type DeferredPdfEdit={kind:'reorder';order:number[]}|{kind:'remove'|'duplicate';pages:number[]}|{kind:'insert-blank';indices:number[];size:{width:number;height:number}}|{kind:'rotate';pages:number[];degrees:90|180|270}|{kind:'text';options:Omit<Parameters<typeof PdfEditAdapter.drawTextOnPages>[1],'signal'>}|{kind:'image';options:Omit<Parameters<typeof PdfEditAdapter.insertImage>[1],'signal'>};
export type WorkflowPdfOperation=(
 | {kind:'callouts';ops:CalloutOps;serialization:'full'|'incremental'}
 | {kind:'rotate';pages:number[];degrees:90|180|270;captureBasis?:boolean}
 | {kind:'reorder';order:number[]}
 | {kind:'remove'|'duplicate';pages:number[]}
 | {kind:'insert-blank';indices:number[];size:{width:number;height:number}}
 | {kind:'insert';at:number;donor:Uint8Array}
 | {kind:'append';donors:Uint8Array[]}
 | {kind:'replace';at:number;donor:Uint8Array;donorPage:number}
 | {kind:'extract';pages:number[];rebindOwners?:boolean}
 | {kind:'text';options:Omit<Parameters<typeof PdfEditAdapter.drawTextOnPages>[1],'signal'>}
 | {kind:'image';options:Omit<Parameters<typeof PdfEditAdapter.insertImage>[1],'signal'>}
 | {kind:'deferred';edits:DeferredPdfEdit[]}
 | {kind:'annotations';annotations:import('@/core/annotations/types').PdfAnnotation[]}
 | {kind:'header-footer';pages:readonly import('@/core/pdf-mutation/types').PdfMutationHeaderFooterPage[];resources:Readonly<Record<string,Uint8Array>>}
 | {kind:'mask';options:Omit<Parameters<typeof PdfEditAdapter.drawRedactionBoxes>[1],'signal'>}) & {checkpointMode?:'full'|'incremental'};
export type DonorResource = { id:number; bytes:Uint8Array };
export type WorkerPdfOperation = WorkflowPdfOperation | (
  ({kind:'insert';at:number;donorId:number}|{kind:'replace';at:number;donorId:number;donorPage:number}|{kind:'append';donorIds:number[]}) & {checkpointMode?:'full'|'incremental'}
);
export type CalloutWriteRequest={id:number;source?:Uint8Array;sourceId:number;operation:WorkerPdfOperation;donorResources?:DonorResource[]};
export type CalloutWriteResponse={id:number;bytes:Uint8Array;append:boolean;incremental?:boolean;rotationBases?:import('../workflowProjectRotation').WorkflowRotation[];pageCount:number;detached:boolean;warnings?:string[];retainedDonorIds?:number[]}|{id:number;error:string;errorName?:string};
/** One checkpoint policy shared by native execution, transport and reporting.
 * A full checkpoint is intentional when deleting or duplicating page objects. */
export function requestsIncrementalCheckpoint(operation:WorkflowPdfOperation):boolean{
  if(operation.kind==='callouts')return operation.serialization==='incremental';
  return operation.checkpointMode==='incremental'&&!['remove','replace','duplicate','extract','annotations'].includes(operation.kind)
    &&!(operation.kind==='deferred'&&operation.edits.some(edit=>edit.kind==='remove'||edit.kind==='duplicate'));
}
export function exactPrefix(source:Uint8Array,result:Uint8Array):boolean{
  if(result.length<source.length)return false;
  for(let i=0;i<source.length;i++)if(source[i]!==result[i])return false;
  return true;
}
