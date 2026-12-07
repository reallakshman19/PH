import type {MacroExecutionResult} from './executor';
import type {MacroOutputFile} from './types';
import {useMacroOutputQueueStore} from './outputQueueStore';
import {materializeWorkflowWriterPdf} from './workflowWriterState';

export function interruptedWorkflowOutputs(result:MacroExecutionResult,name:string):MacroOutputFile[]{
  if(result.recoveryOutcome==='recovered')return [...result.outputFiles];
  return result.success?[{name:'Recovered-'+name,bytes:result.finalBytes},...result.outputFiles]:[...result.outputFiles];
}
/** Optional handoff does not determine whether completed bytes survive. */
export async function publishWorkflowOutputs(files:readonly MacroOutputFile[],provenance:NonNullable<Parameters<ReturnType<typeof useMacroOutputQueueStore.getState>['enqueueDurableOutputs']>[1]>,handoff?:(files:MacroOutputFile[])=>void|Promise<void>){
  if(!files.length)return {warnings:[] as string[],retained:0};
  const warnings:string[]=[];
  if(handoff){
    try{await handoff([...files]);return {warnings,retained:files.length};}
    catch(error){warnings.push('Output handoff unavailable; retaining a separate copy: '+String(error));}
  }
  const custody=await useMacroOutputQueueStore.getState().enqueueDurableOutputs(files,provenance);
  if(custody.warning)warnings.push(custody.warning);
  return {warnings,retained:custody.ids.length};
}
export async function recoverWorkflowPrimary(result:MacroExecutionResult,name:string,policy:import('./types').MacroRecipe['editableFallback']){
  let bytes=result.finalBytes;const warnings:string[]=[];
  try{const materialized=await materializeWorkflowWriterPdf(bytes,result.stagedWriterState,policy);bytes=materialized.bytes;warnings.push(...materialized.warnings);}
  catch(error){warnings.push('Editable recovery export unavailable; native PDF retained. '+String(error));}
  return {files:[...result.outputFiles,{name:'Recovered-'+name,bytes}],warnings};
}
