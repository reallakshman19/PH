import {remapWorkflowProject} from './workflowProjectDependencies';
import {resolvePageSelector} from './steps/page-ops';
import {remapWorkflowWriterState,appendWorkflowWriter} from './workflowWriterState';
import type { MacroStep } from './types';
import type { MacroMutableState, StepResult } from './registry';
import type { MacroExecutionBudget } from './resourceBudget';
import { advanceMacroPageLineage } from './pageLineage';
import { applyMacroSideEffects } from './transaction';

/** A single publication path for top-level and nested operation effects.
 * Children publish exactly once; the composite result only describes them. */
export function commitMacroStepEffects(
  state: MacroMutableState, step: MacroStep, result: StepResult, budget?: MacroExecutionBudget,
): void {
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
  if(state.writerState&&before&&state.pageLineage)state.writerState=remapWorkflowWriterState(state.writerState,before,state.pageLineage);
  for(const effect of result.sideEffects)if(effect.type==='writer_table_staged')appendWorkflowWriter(state,effect.elements,effect.fallbackBytes,effect.assets,effect.project);
  applyMacroSideEffects(result.sideEffects, state);
}
