import {remapWorkflowProject} from './workflowProjectDependencies';
import {resolvePageSelector} from './steps/page-ops';
import {remapWorkflowWriterState,appendWorkflowWriter} from './workflowWriterState';
import type {MacroExecutionContext} from './types';
import type { MacroStep } from './types';
import type { MacroMutableState, StepResult } from './registry';
import type { MacroExecutionBudget } from './resourceBudget';
import { advanceMacroPageLineage } from './pageLineage';
import { applyMacroSideEffects } from './transaction';

/** A single publication path for top-level and nested operation effects.
 * Children publish exactly once; the composite result only describes them. */
export async function commitMacroStepEffects(
  state: MacroMutableState, step: MacroStep, result: StepResult, budget?: MacroExecutionBudget,ctx?:MacroExecutionContext,
): Promise<void> {
  if (result.effectsApplied) return;
  budget?.afterStep(state, result.sideEffects);
  // Rotation changes display-space engineering geometry and OCR viewport
  // transforms. Retain affected page dependencies in the original snapshot;
  // never stamp old geometry as belonging to the new view.
  if(step.op==='rotate_pages'&&state.writerState?.project&&result.sideEffects.some(effect=>effect.type==='bytes_updated')){
    const rotated=new Set(resolvePageSelector(step.selector,state).map(page=>page-1));
    state.writerState={...state.writerState,project:remapWorkflowProject(state.writerState.project,index=>rotated.has(index)?undefined:index)};
    state.logs.push('[warning] Rotated-page OCR/engineering data retained in full source project; reacquire geometry for rotated pages.');
  }
  const before=state.pageLineage;
  advanceMacroPageLineage(state, step, result);
  const runtime=ctx?.options?.__dependencies,signal=ctx?.options?.abortSignal;
  if(state.writerState&&before&&state.pageLineage){
    const writer=state.writerState,after=state.pageLineage;
    if(runtime&&writer.project&&!(before.length===after.length&&before.every((page,index)=>page.instanceId===after[index].instanceId))){
      const byId=new Map(after.map((page,index)=>[page.instanceId,index]));
      const mapping=before.flatMap((page,index)=>{const target=byId.get(page.instanceId);return target===undefined?[]:[[index,target] as [number,number]];});
      const task=runtime.remap(writer.project,mapping,signal);
      const project=await (budget?budget.run(task,'project page remapping',()=>runtime.dispose()):task);
      state.writerState={...remapWorkflowWriterState({...writer,project:undefined},before,after),project};
    }else state.writerState=remapWorkflowWriterState(writer,before,after);
  }
  for(const effect of result.sideEffects)if(effect.type==='writer_table_staged'){
    const previous=state.writerState?.project;
    if(runtime&&previous&&effect.project){
      const task=runtime.merge(previous,effect.project,signal);
      const project=await (budget?budget.run(task,'project namespace merge',()=>runtime.dispose()):task);
      appendWorkflowWriter(state,effect.elements,effect.fallbackBytes,effect.assets);
      state.writerState={...state.writerState!,project};
    }else appendWorkflowWriter(state,effect.elements,effect.fallbackBytes,effect.assets,effect.project);
  }
  if(runtime)state.logs.push(...runtime.takeWarnings().map(message=>'[dependency warning] '+message));
  applyMacroSideEffects(result.sideEffects, state);
}
