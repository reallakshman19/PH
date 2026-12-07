import { templateVarEngine } from '../template-vars';
import { macroRegistry,compactMacroStepResult } from '../registry';
import type { MacroMutableState, StepResult } from '../registry';
import type { MacroExecutionContext, MacroCondition, MacroStep } from '../types';
import { executeMacroStep, progressiveExecution } from '../executeStep';

type ConditionalStep = Extract<MacroStep, { op: 'conditional' }>;
type ApplyTemplateVarsStep = Extract<MacroStep, { op: 'apply_template_vars' }>;

async function executeConditional(
  step: ConditionalStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  const conditionMet = evaluateCondition(step.condition as MacroCondition, ctx, state);
  const branch = conditionMet ? step.then : (step.else ?? []);
  const mergedSideEffects: StepResult['sideEffects'] = [];
  const subResults: StepResult[] = [];

  for (const subStep of branch) {
    const result = await executeMacroStep(templateVarEngine.expandRuntimeStep(subStep,state.templateVars), ctx, state);
    const record=ctx.options?.compactStepResults?compactMacroStepResult(result):result;
    subResults.push(record);
    mergedSideEffects.push(...record.sideEffects);

    if (result.message) state.logs.push('[conditional] ' + subStep.op + ': ' + result.message);
    if (result.status === 'error' && !progressiveExecution(ctx)) break;
  }

  return {
    status: subResults.some((result) => result.status === 'error') ? 'error' :
            subResults.some((result) => result.status === 'warning') ? 'warning' : 'success',
    message: `Conditional: condition=${conditionMet}, ran ${subResults.length} step(s)`,
    sideEffects: mergedSideEffects,
    effectsApplied: true,
  };
}

function evaluateCondition(condition: MacroCondition, ctx: MacroExecutionContext, state: MacroMutableState): boolean {
  switch (condition.type) {
    case 'page_count_gt': return state.pageCount > condition.value;
    case 'page_count_lt': return state.pageCount < condition.value;
    case 'filename_contains': return (ctx.fileName ?? '').includes(condition.value);
    case 'custom_var_equals': return state.templateVars[condition.key] === condition.value;
    default: return false;
  }
}

async function executeApplyTemplateVars(
  step: ApplyTemplateVarsStep,
  _ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  Object.assign(state.templateVars, step.vars);
  return {
    status: 'success',
    message: `Applied ${Object.keys(step.vars).length} template var(s)`,
    sideEffects: [],
  };
}

macroRegistry.register('conditional', executeConditional);
macroRegistry.register('apply_template_vars', executeApplyTemplateVars);
