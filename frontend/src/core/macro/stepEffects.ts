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
  const before=state.pageLineage;
  advanceMacroPageLineage(state, step, result);
  if(state.writerState&&before&&state.pageLineage)state.writerState=remapWorkflowWriterState(state.writerState,before,state.pageLineage);
  for(const effect of result.sideEffects)if(effect.type==='writer_table_staged')appendWorkflowWriter(state,effect.elements,effect.fallbackBytes,effect.assets);
  applyMacroSideEffects(result.sideEffects, state);
}
