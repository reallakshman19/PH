import { outputAlias,isOutputReference } from './resources/outputBindings';
import { macroRegistry, type MacroMutableState, type StepResult, type SideEffect } from './registry';
import type { MacroExecutionContext, MacroStep } from './types';
import { macroValidator } from './validator';
import { getMacroExecutionBudget, MacroResourceLimitError } from './resourceBudget';
import { isOperationCancelledError } from '@/core/cancellation/operationCancellation';
import { commitMacroStepEffects } from './stepEffects';
import { canCarryWorkflowWriter, prepareWorkflowWriterVisibleTransition,workflowFlowCrossesSelection } from './workflowWriterState';
import {resolvePageSelector} from './steps/page-ops';

export function progressiveExecution(ctx: MacroExecutionContext): boolean {
  return ctx.options?.progressive ?? (ctx.options?.abortOnError === undefined && ctx.options?.rollbackOnError === undefined);
}
const structural = new Set<MacroStep['op']>(['merge_files','insert_pdf','replace_page','insert_blank_page','add_content_page','add_image_header_page','remove_pages','split_pages','duplicate_pages','reorder_pages']);
function errorResult(message: string): StepResult { return { status: 'error', message, sideEffects: [] }; }
function dependentTarget(step: MacroStep, state: MacroMutableState): string | undefined {
  const selector = 'selector' in step ? step.selector : step.op==='place_isonote_batch'?step.findTag?.selector:undefined;
  if (state.selectionUncertain && (selector?.mode === 'selected' || (!selector && ['place_rich_textbox','place_professional_callout','place_table','adjust_image'].includes(step.op)))) {
    return 'The earlier page selection was not applied; select pages again before targeting them.';
  }
  if (!state.pageTargetsUncertain) return;
  if (selector?.mode === 'list' || selector?.mode === 'range' || selector?.mode === 'odd' || selector?.mode === 'even'
    || step.op === 'replace_page' || step.op === 'reorder_pages' || step.op === 'insert_pdf' || (step.op === 'place_isonote_batch' && (!step.findTag || ['list','range','odd','even'].includes(step.findTag.selector.mode)))
    || ('position' in step && (step.position.mode === 'before' || step.position.mode === 'after'))) {
    return 'An earlier structural operation was incomplete. Positional targets may now refer to different pages.';
  }
}
function fork(state: MacroMutableState): MacroMutableState {
  // Production PDF adapters return new byte arrays; do not copy every large PDF
  // per step. Mutable bookkeeping is always isolated from an abandoned task.
  return { ...state, selectedPages: [...state.selectedPages], pageLineage: state.pageLineage?.map(page => ({ ...page })),
    templateVars: Object.assign(Object.create(null),state.templateVars), namedOutputs:{...state.namedOutputs}, outputFiles: [...state.outputFiles], logs: [...state.logs] };
}
export async function executeMacroStep(step: MacroStep, ctx: MacroExecutionContext, state: MacroMutableState,alreadyCounted=false): Promise<StepResult> {
  const budget = getMacroExecutionBudget(ctx);
  if(step.enabled===false)return {status:'success',message:'Disabled step — not executed.',sideEffects:[],effectsApplied:true,skipped:true};
  if(!alreadyCounted)budget?.beforeStep(step);
  const progressive = progressiveExecution(ctx);
  const local = fork(state);
  let result: StepResult;
  try {
    const dependency = progressive ? dependentTarget(step, state) : undefined;
    const useCurrent = ctx.options?.pageTargetRecovery === 'use-current-document';
    if (dependency && !useCurrent) result = errorResult('Not applied: ' + dependency);
    else {
      // Validate each operation rather than requiring every unrelated step to
      // be valid before a usable workflow can run. Branch children validate independently.
      const shell = step.op === 'conditional' ? { ...step, then: [{ op: 'select_pages' as const, selector: { mode: 'all' as const } }], else: undefined } : step;
      const validation = progressive ? macroValidator.validate({ id: 'step', name: 'Step', steps: [shell] }) : undefined;
      if (validation && !validation.valid && !(step.op === 'replace_annotation_properties' && validation.errors.every(error => error.field.endsWith('.rules')))) result = errorResult(validation.errors.map(error => error.message).join('; '));
      else {
        const load=ctx.options?.__resolveStepResources?.(step);
        const resolved=load?(budget?await budget.run(load,step.op+' resources'):await load):undefined;
        const files=Object.assign(Object.create(null) as Record<string,Uint8Array>,resolved?.files??ctx.donorFiles);
        for(const id of Object.keys(files))if(isOutputReference(id))delete files[id];
        for(const [id,bytes] of Object.entries(local.namedOutputs??{}))if(bytes)files[id]=bytes;
        const carry=canCarryWorkflowWriter(step);
        const partialFlow=!!local.writerState?.elements.length&&(step.op==='split_pages'||step.op==='remove_pages')&&workflowFlowCrossesSelection(local.writerState.elements,resolvePageSelector(step.selector,local).map(page=>page-1));
        let flowPartition:NonNullable<MacroExecutionContext['options']>['__flowPartition'];
        if(partialFlow&&local.writerState&&(step.op==='split_pages'||step.op==='remove_pages')){
          try{
            const {partitionWorkflowTablePair}=await import('./workflowTablePartition');
            const task=partitionWorkflowTablePair(local.workingBytes,local.writerState,resolvePageSelector(step.selector,local).map(page=>page-1),local.pageCount,ctx.options?.abortSignal);
            flowPartition=budget?await budget.run(task,step.op+' measured table partition'):await task;
          }catch(error){if(isOperationCancelledError(error)||ctx.options?.abortSignal?.aborted||error instanceof MacroResourceLimitError)throw error;}
        }
        const incompatible=!!local.writerState?.elements.length&&(!carry||partialFlow&&!flowPartition);
        if(incompatible&&ctx.options?.editableFallback==='skip'){
          return {status:'warning',message:'Not applied: '+step.op+' requires a visible PDF representation. Configured recovery preserves editable objects and continues.',sideEffects:[],skipped:true};
        }
        // A geometry/content-reading operation may need visible overlay bytes.
        // Transition only inside this step's isolated copy; preserve an editable
        // checkpoint when the operation actually succeeds.
        const transitionTask=incompatible?prepareWorkflowWriterVisibleTransition(local.workingBytes,local.writerState!):undefined;
        const transition=transitionTask?(budget?await budget.run(transitionTask,step.op+' editable recovery'):await transitionTask):undefined;
        if(transition){local.workingBytes=transition.visibleBytes;local.writerState=undefined;}
        const operation = macroRegistry.execute(step, {...ctx,donorFiles:files,options:{...ctx.options,__flowPartition:flowPartition,__terminalWriterTable:!!ctx.options?.__writerFingerprint&&carry,
          // In-step recovery must also carry the separate editable checkpoint
          // when the step runs against a configured visible transition.
          __onCommittedStep:transition&&ctx.options?.__onCommittedStep?partial=>{
            const name='Editable-before-'+step.op+'-'+(partial.outputFiles.length+1)+'-'+ctx.fileName.replace(/[^a-z0-9_.-]/gi,'_');
            ctx.options?.__onCommittedStep?.({...partial,outputFiles:[...partial.outputFiles,{name,bytes:transition.editableBytes}]});
          }:ctx.options?.__onCommittedStep}}, local);
        result = budget ? await budget.run(operation, step.op,()=>ctx.options?.__pdfMutation?.dispose()) : await operation;
        const mutationWarnings=ctx.options?.__pdfMutation?.takeWarnings()??[];
        if(mutationWarnings.length){local.logs.push(...mutationWarnings.map(message=>'[mutation warning] '+message));result={...result,status:result.status==='error'?'error':'warning',message:[result.message,...mutationWarnings].filter(Boolean).join(' ')};}
        // Bind only operation-owned outputs, not separately published recovery copies.
        const operationOutputs=result.sideEffects.filter((effect):effect is Extract<SideEffect,{type:'output_file'}>=>effect.type==='output_file'&&!effect.recoveryCopy);
        if(transition){
          if(result.status==='error'||!result.sideEffects.some(effect=>effect.type==='bytes_updated'||effect.type==='output_file')){
            return {...result,status:result.status==='error'?'error':'warning',message:(result.message??'')+' Editable state retained; no visible transition committed.',sideEffects:[],skipped:result.status!=='error'};
          }
          const name='Editable-before-'+step.op+'-'+(local.outputFiles.length+1)+'-'+ctx.fileName.replace(/[^a-z0-9_.-]/gi,'_');
          result={...result,status:'warning',message:(result.message??'')+' Configured visible recovery applied; editable checkpoint saved separately. '+transition.warnings.join(' '),sideEffects:[{type:'output_file',name,bytes:transition.editableBytes},{type:'bytes_updated',bytes:transition.visibleBytes},...result.sideEffects]};
        }
        if(resolved?.warnings.length){
          local.logs.push(...resolved.warnings.map(message=>'[resource warning] '+message));
          if(result.status!=='error')result={...result,status:'warning',message:[result.message,...resolved.warnings].filter(Boolean).join(' ')};
        }
        budget?.checkpoint(step.op + ' result');
        if (dependency && useCurrent && result.status !== 'error') {
          result = {...result, status:'warning', message: (result.message ?? '') + ' Configured recovery: used current document targets. ' + dependency};
        }
        if (result.status !== 'error' || result.effectsApplied) {
          // The remainder still uses original occurrence indices. The normal
          // effect commit remaps those indices exactly once after page removal.
          if(flowPartition&&result.sideEffects.some(effect=>effect.type==='bytes_updated')&&!result.structuralIncomplete)local.writerState=flowPartition.remaining;
          await commitMacroStepEffects(local, step, result, budget,ctx);
          const alias=outputAlias(step);
          if(alias){
            const outputs=operationOutputs;
            local.namedOutputs??={};
            if(Object.prototype.hasOwnProperty.call(local.namedOutputs,alias)){local.namedOutputs[alias]=null;result={...result,status:'warning',message:(result.message??'')+' Duplicate output binding; downstream reference is ambiguous.'};}
            else local.namedOutputs[alias]=outputs.length===1?outputs[0].bytes:null;
          }
          Object.assign(state, local);
          // Child steps in a conditional are individually committed to their
          // detached state. Capture their latest usable checkpoint before the
          // outer branch promise can be interrupted by timeout or cancellation.
          ctx.options?.__onCommittedStep?.(state);
        }
      }
    }
  } catch (error) {
    if (isOperationCancelledError(error)) throw error;
    if (error instanceof MacroResourceLimitError && (!progressive || !['MACRO_WORKING_PDF_BYTES_EXCEEDED','MACRO_OUTPUT_FILES_EXCEEDED','MACRO_OUTPUT_BYTES_EXCEEDED'].includes(error.code))) throw error;
    if (!progressive) throw error;
    result = errorResult(error instanceof Error ? error.message : String(error));
  }
  const failedAlias=outputAlias(step);
  if(failedAlias&&result.status==='error'){state.namedOutputs??={};state.namedOutputs[failedAlias]=null;}
  if(structural.has(step.op)&&!(step.op==='remove_pages'&&result.message?.startsWith('Cannot remove all pages.'))){
    const changed=result.sideEffects.some(effect=>effect.type==='bytes_updated');
    // A completed structural change with a representation/storage warning still
    // has an authoritative page occurrence order. Missing/partial structural
    // inputs cannot establish the intended later numerical positions.
    if(result.structuralIncomplete||result.status==='error'||(result.status==='warning'&&!changed))state.pageTargetsUncertain=true;
  }
  if (step.op === 'select_pages') {
    state.selectionUncertain=result.status==='error'||(result.status==='warning'&&!result.sideEffects.some(effect=>effect.type==='selection_changed'));
  }
  // Error results never expose rolled-back child effects as committed mutations.
  return { ...result, sideEffects: result.status === 'error' && !result.effectsApplied ? [] : result.sideEffects, effectsApplied: true };
}
