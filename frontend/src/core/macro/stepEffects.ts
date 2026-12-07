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
  advanceMacroPageLineage(state, step, result);
  applyMacroSideEffects(result.sideEffects, state);
}
