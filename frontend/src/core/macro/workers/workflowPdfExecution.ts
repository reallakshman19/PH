import {PdfEditAdapter,type PdfEditOperationOptions} from '@/adapters/pdf-edit/PdfEditAdapter';
import {raceWithAbort,throwIfAborted,isOperationCancelledError} from '@/core/cancellation/operationCancellation';
import {WorkflowCalloutWriter,WorkflowPdfOperationError} from './calloutWriteClient';
import {exactPrefix,type WorkflowPdfOperation,type CalloutOps} from './calloutWriteProtocol';
import type {RetainedWorkflowPdfSession} from './retainedPdfSession';
import type {MacroExecutionContext,MacroRecipe} from '../types';
import type {PdfMutationCommitResult} from '@/core/pdf-mutation/types';
import {getMacroExecutionBudget,MacroResourceLimitError} from '../resourceBudget';
import {workflowWorkerScheduler} from '@/core/execution/workflowWorkerScheduler';

type Mode=NonNullable<MacroRecipe['pdfMutationMode']>;
type Recovery=NonNullable<MacroRecipe['pdfWorkerRecovery']>;
function optionalArgs(options?:PdfEditOperationOptions):[]|[PdfEditOperationOptions]{return options?[options]:[];}
/** One workflow owns its workers, parsed session and result metadata. Legacy
 * adapters remain the configurable compatibility route, never a fake engine. */
export class WorkflowPdfExecution{
  readonly mode:Mode;
  private readonly recovery:Recovery;
  private readonly checkpointMode:NonNullable<MacroRecipe['pdfCheckpointMode']>;
  private incrementalWarning=false;
  private readonly counts=new WeakMap<Uint8Array,number>();
  private readonly rotationBases=new WeakMap<Uint8Array,NonNullable<PdfMutationCommitResult['rotationBases']>>();
  readRotationBases(bytes:Uint8Array){return this.rotationBases.get(bytes);}
  private readonly warnings:string[]=[];
  private worker?:WorkflowCalloutWriter;
  private main?:RetainedWorkflowPdfSession;
  private workerUnavailable=false;
  private closed=false;
  constructor(mode:Mode,recovery:Recovery,checkpointMode:NonNullable<MacroRecipe['pdfCheckpointMode']>='incremental'){this.mode=mode;this.recovery=recovery;this.checkpointMode=checkpointMode;}
  takeWarnings(){return this.warnings.splice(0);}
  async deferred(source:Uint8Array,edits:import('./calloutWriteProtocol').DeferredPdfEdit[],ctx:MacroExecutionContext){
    // A compatibility recovery must not silently execute the group via a
    // different path: the scheduler can replay the original steps separately.
    return this.execute(source,{kind:'deferred',edits},ctx,async()=>{throw Error('Deferred group requires individual compatibility execution.');});
  }
  remember(bytes:Uint8Array,count:number){this.counts.set(bytes,count);}
  async execute(source:Uint8Array,operation:WorkflowPdfOperation,ctx:MacroExecutionContext,legacy:()=>Promise<Uint8Array>,mode=this.mode,recovery:'main'|'legacy'|'skip'=this.recovery):Promise<Uint8Array>{
    const signal=ctx.options?.abortSignal;
    throwIfAborted(signal,'workflow PDF mutation');
    if(this.closed)throw Error('PDF workflow execution closed.');
    if(mode==='legacy')return legacy();
    operation={...operation,checkpointMode:this.checkpointMode};
    let result:(PdfMutationCommitResult & {warnings?:string[]})|undefined;
    let appended:boolean|undefined;
    const budget=getMacroExecutionBudget(ctx);
    if(mode==='worker'&&!this.workerUnavailable){
      try{
        const worker=this.worker??=new WorkflowCalloutWriter();
        const task=workflowWorkerScheduler.run('workflow PDF worker',signal,()=>worker.mutate(source,operation,signal));
        const response=await (budget?budget.run(task,'workflow PDF worker',()=>worker.dispose()):task);
        result=response;appended=response.incremental;
      }catch(error){
        throwIfAborted(signal,'workflow PDF worker');
        if(isOperationCancelledError(error)||error instanceof MacroResourceLimitError)throw error;
        // A native appearance limitation is a real operation outcome. Only
        // worker-environment errors may use the configured execution recovery.
        if(error instanceof WorkflowPdfOperationError&&!(operation.kind==='annotations'&&error.name==='ReferenceError'))throw error;
        this.workerUnavailable=true;
        this.warnings.push('PDF worker operation unavailable; '+String(error)+'. Configured recovery: '+recovery+'.');
      }
    }
    if(!result){
      if(mode==='worker'&&recovery==='skip')throw Error('Configured worker-only execution: operation not applied.');
      if(mode==='worker'&&recovery==='legacy')return legacy();
      if(this.closed)throw Error('PDF workflow execution closed.');
      const {RetainedWorkflowPdfSession}=await import('./retainedPdfSession');
      if(this.closed)throw Error('PDF workflow execution closed.');
      const session=this.main??=new RetainedWorkflowPdfSession();
      const task=raceWithAbort(session.execute(source,operation,signal),signal,'workflow PDF mutation',()=>{session.dispose();this.main=undefined;});
      result=await (budget?budget.run(task,'workflow PDF mutation',()=>{session.dispose();this.main=undefined;}):task);
    }
    throwIfAborted(signal,'workflow PDF result');
    if(this.closed)throw Error('PDF workflow execution closed.');
    const eligible=operation.kind==='callouts'?operation.serialization==='incremental':operation.checkpointMode==='incremental'&&!['remove','replace','duplicate','extract','annotations'].includes(operation.kind);
    if(eligible&&!this.incrementalWarning&&!(appended??result.incremental??exactPrefix(source,result.bytes))){this.incrementalWarning=true;this.warnings.push('Incremental checkpoint unavailable for this revision; retained full native PDF output.');}
    this.warnings.push(...(result.warnings??[]));
    if(result.rotationBases)this.rotationBases.set(result.bytes,result.rotationBases);
    this.remember(result.bytes,result.pageCount);return result.bytes;
  }
  count(bytes:Uint8Array,options?:PdfEditOperationOptions){const known=this.counts.get(bytes);return known===undefined?PdfEditAdapter.countPages(bytes,...optionalArgs(options)):Promise.resolve(known);}
  dispose(){this.closed=true;this.worker?.dispose();this.main?.dispose();}
}

/** Existing executors keep their typed parameters and page-lineage logic.
 * Only the actual byte-producing mutation is routed into the shared session. */
export function workflowPdfEdit(ctx:MacroExecutionContext){
  const runtime=ctx.options?.__pdfMutation;
  const run=(source:Uint8Array,op:WorkflowPdfOperation,legacy:()=>Promise<Uint8Array>)=>runtime?runtime.execute(source,op,ctx,legacy):legacy();
  return {
    countPages:(bytes:Uint8Array,opts?:PdfEditOperationOptions)=>runtime?runtime.count(bytes,opts):PdfEditAdapter.countPages(bytes,...optionalArgs(opts)),
    rotatePages:(bytes:Uint8Array,pages:number[],degrees:number,opts?:PdfEditOperationOptions,captureBasis=false)=>[90,180,270].includes(degrees)?run(bytes,{kind:'rotate',pages,degrees:degrees as 90|180|270,captureBasis},()=>PdfEditAdapter.rotatePages(bytes,pages,degrees,...optionalArgs(opts))):PdfEditAdapter.rotatePages(bytes,pages,degrees,...optionalArgs(opts)),
    reorderPages:(bytes:Uint8Array,order:number[],opts?:PdfEditOperationOptions)=>run(bytes,{kind:'reorder',order},()=>PdfEditAdapter.reorderPages(bytes,order,...optionalArgs(opts))),
    removePages:(bytes:Uint8Array,pages:number[],opts?:PdfEditOperationOptions)=>run(bytes,{kind:'remove',pages},()=>PdfEditAdapter.removePages(bytes,pages,...optionalArgs(opts))),
    duplicatePages:(bytes:Uint8Array,pages:number[],opts?:PdfEditOperationOptions)=>run(bytes,{kind:'duplicate',pages},()=>PdfEditAdapter.duplicatePages(bytes,pages,...optionalArgs(opts))),
    extractPages:(bytes:Uint8Array,pages:number[],opts?:PdfEditOperationOptions)=>run(bytes,{kind:'extract',pages:[...new Set(pages)].sort((a,b)=>a-b)},()=>PdfEditAdapter.extractPages(bytes,pages,...optionalArgs(opts))),
    insertBlankPages:(bytes:Uint8Array,indices:number[],size:{width:number;height:number},opts?:PdfEditOperationOptions)=>run(bytes,{kind:'insert-blank',indices,size},async()=>{let out=bytes;for(const index of indices)out=await PdfEditAdapter.insertBlankPage(out,index,size,...optionalArgs(opts));return out;}),
    merge:(bytes:Uint8Array,donors:Uint8Array[],opts?:PdfEditOperationOptions)=>run(bytes,{kind:'append',donors},()=>PdfEditAdapter.merge(bytes,donors,...optionalArgs(opts))),
    insertAt:(bytes:Uint8Array,donor:Uint8Array,at:number,opts?:PdfEditOperationOptions)=>run(bytes,{kind:'insert',at,donor},()=>PdfEditAdapter.insertAt(bytes,donor,at,...optionalArgs(opts))),
    replacePage:(bytes:Uint8Array,at:number,donor:Uint8Array,donorPage:number,opts?:PdfEditOperationOptions)=>run(bytes,{kind:'replace',at,donor,donorPage},()=>PdfEditAdapter.replacePage(bytes,at,donor,donorPage,...optionalArgs(opts))),
    drawTextOnPages:(bytes:Uint8Array,options:Parameters<typeof PdfEditAdapter.drawTextOnPages>[1])=>{const payload={...options};delete payload.signal;return run(bytes,{kind:'text',options:payload},()=>PdfEditAdapter.drawTextOnPages(bytes,options));},
    insertImage:(bytes:Uint8Array,options:Parameters<typeof PdfEditAdapter.insertImage>[1])=>{const payload={...options};delete payload.signal;return run(bytes,{kind:'image',options:payload},()=>PdfEditAdapter.insertImage(bytes,options));},
    drawRedactionBoxes:(bytes:Uint8Array,options:Parameters<typeof PdfEditAdapter.drawRedactionBoxes>[1])=>{const payload={...options};delete payload.signal;return run(bytes,{kind:'mask',options:payload},()=>PdfEditAdapter.drawRedactionBoxes(bytes,options));},
    annotations:(bytes:Uint8Array,annotations:import('@/core/annotations/types').PdfAnnotation[])=>run(bytes,{kind:'annotations',annotations},async()=>{const {writeNativePdfAnnotations}=await import('@/core/pdf-annotations/nativeAnnotationWriter');return (await writeNativePdfAnnotations(bytes,annotations)).bytes;}),
    headerFooter:(input:import('@/core/header-footer/pdfWriter').HeaderFooterPdfWriteInput)=>{
      const legacy=async()=>{const {pdfLibHeaderFooterWriter}=await import('@/core/header-footer/pdfLibHeaderFooterWriter');const result=await pdfLibHeaderFooterWriter.write(input);return result;};
      if(!runtime||runtime.mode==='legacy')return legacy();
      const legacyWarnings:string[]=[];
      return runtime.execute(input.baseBytes,{kind:'header-footer',pages:input.pages,resources:input.binaryResources},ctx,async()=>{const result=await legacy();legacyWarnings.push(...result.warnings);return result.bytes;}).then(bytes=>({bytes,warnings:[...legacyWarnings,...runtime.takeWarnings()]}));
    },
    callouts:(bytes:Uint8Array,ops:CalloutOps,serialization:'full'|'incremental',mode?:Mode,recovery?:'main'|'legacy'|'skip')=>runtime?runtime.execute(bytes,{kind:'callouts',ops,serialization},ctx,()=>PdfEditAdapter.drawProfessionalCallouts(bytes,ops,ctx.options?.abortSignal,serialization),mode,recovery):PdfEditAdapter.drawProfessionalCallouts(bytes,ops,ctx.options?.abortSignal,serialization),
  };
}
