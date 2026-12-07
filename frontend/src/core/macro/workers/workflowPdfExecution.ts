import {PdfEditAdapter,type PdfEditOperationOptions} from '@/adapters/pdf-edit/PdfEditAdapter';
import {raceWithAbort,throwIfAborted,isOperationCancelledError} from '@/core/cancellation/operationCancellation';
import {WorkflowCalloutWriter} from './calloutWriteClient';
import type {WorkflowPdfOperation,CalloutOps} from './calloutWriteProtocol';
import type {RetainedWorkflowPdfSession} from './retainedPdfSession';
import type {MacroExecutionContext,MacroRecipe} from '../types';
import type {PdfMutationCommitResult} from '@/core/pdf-mutation/types';
import {getMacroExecutionBudget,MacroResourceLimitError} from '../resourceBudget';

type Mode=NonNullable<MacroRecipe['pdfMutationMode']>;
type Recovery=NonNullable<MacroRecipe['pdfWorkerRecovery']>;
/** One workflow owns its workers, parsed session and result metadata. Legacy
 * adapters remain the configurable compatibility route, never a fake engine. */
export class WorkflowPdfExecution{
  readonly mode:Mode;
  private readonly recovery:Recovery;
  private readonly counts=new WeakMap<Uint8Array,number>();
  private readonly warnings:string[]=[];
  private worker?:WorkflowCalloutWriter;
  private main?:RetainedWorkflowPdfSession;
  private workerUnavailable=false;
  private closed=false;
  constructor(mode:Mode,recovery:Recovery){this.mode=mode;this.recovery=recovery;}
  takeWarnings(){return this.warnings.splice(0);}
  remember(bytes:Uint8Array,count:number){this.counts.set(bytes,count);}
  async execute(source:Uint8Array,operation:WorkflowPdfOperation,ctx:MacroExecutionContext,legacy:()=>Promise<Uint8Array>,mode=this.mode,recovery:'main'|'legacy'|'skip'=this.recovery):Promise<Uint8Array>{
    const signal=ctx.options?.abortSignal;
    throwIfAborted(signal,'workflow PDF mutation');
    if(this.closed)throw Error('PDF workflow execution closed.');
    if(mode==='legacy')return legacy();
    let result:PdfMutationCommitResult|undefined;
    const budget=getMacroExecutionBudget(ctx);
    if(mode==='worker'&&!this.workerUnavailable){
      try{
        const worker=this.worker??=new WorkflowCalloutWriter();
        const task=worker.mutate(source,operation,signal);
        result=await (budget?budget.run(task,'workflow PDF worker',()=>worker.dispose()):task);
      }catch(error){
        throwIfAborted(signal,'workflow PDF worker');
        if(isOperationCancelledError(error)||error instanceof MacroResourceLimitError)throw error;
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
    this.remember(result.bytes,result.pageCount);return result.bytes;
  }
  count(bytes:Uint8Array,options?:PdfEditOperationOptions){const known=this.counts.get(bytes);return known===undefined?PdfEditAdapter.countPages(bytes,options):Promise.resolve(known);}
  dispose(){this.closed=true;this.worker?.dispose();this.main?.dispose();}
}

/** Existing executors keep their typed parameters and page-lineage logic.
 * Only the actual byte-producing mutation is routed into the shared session. */
export function workflowPdfEdit(ctx:MacroExecutionContext){
  const runtime=ctx.options?.__pdfMutation;
  const run=(source:Uint8Array,op:WorkflowPdfOperation,legacy:()=>Promise<Uint8Array>)=>runtime?runtime.execute(source,op,ctx,legacy):legacy();
  return {
    countPages:(bytes:Uint8Array,opts?:PdfEditOperationOptions)=>runtime?runtime.count(bytes,opts):PdfEditAdapter.countPages(bytes,opts),
    rotatePages:(bytes:Uint8Array,pages:number[],degrees:number,opts?:PdfEditOperationOptions)=>[90,180,270].includes(degrees)?run(bytes,{kind:'rotate',pages,degrees:degrees as 90|180|270},()=>PdfEditAdapter.rotatePages(bytes,pages,degrees,opts)):PdfEditAdapter.rotatePages(bytes,pages,degrees,opts),
    reorderPages:(bytes:Uint8Array,order:number[],opts?:PdfEditOperationOptions)=>run(bytes,{kind:'reorder',order},()=>PdfEditAdapter.reorderPages(bytes,order,opts)),
    removePages:(bytes:Uint8Array,pages:number[],opts?:PdfEditOperationOptions)=>run(bytes,{kind:'remove',pages},()=>PdfEditAdapter.removePages(bytes,pages,opts)),
    duplicatePages:(bytes:Uint8Array,pages:number[],opts?:PdfEditOperationOptions)=>run(bytes,{kind:'duplicate',pages},()=>PdfEditAdapter.duplicatePages(bytes,pages,opts)),
    extractPages:(bytes:Uint8Array,pages:number[],opts?:PdfEditOperationOptions)=>run(bytes,{kind:'extract',pages:[...new Set(pages)].sort((a,b)=>a-b)},()=>PdfEditAdapter.extractPages(bytes,pages,opts)),
    insertBlankPages:(bytes:Uint8Array,indices:number[],size:{width:number;height:number},opts?:PdfEditOperationOptions)=>run(bytes,{kind:'insert-blank',indices,size},async()=>{let out=bytes;for(const index of indices)out=await PdfEditAdapter.insertBlankPage(out,index,size,opts);return out;}),
    merge:(bytes:Uint8Array,donors:Uint8Array[],opts?:PdfEditOperationOptions)=>run(bytes,{kind:'append',donors},()=>PdfEditAdapter.merge(bytes,donors,opts)),
    insertAt:(bytes:Uint8Array,donor:Uint8Array,at:number,opts?:PdfEditOperationOptions)=>run(bytes,{kind:'insert',at,donor},()=>PdfEditAdapter.insertAt(bytes,donor,at,opts)),
    replacePage:(bytes:Uint8Array,at:number,donor:Uint8Array,donorPage:number,opts?:PdfEditOperationOptions)=>run(bytes,{kind:'replace',at,donor,donorPage},()=>PdfEditAdapter.replacePage(bytes,at,donor,donorPage,opts)),
    callouts:(bytes:Uint8Array,ops:CalloutOps,serialization:'full'|'incremental',mode?:Mode,recovery?:'main'|'legacy'|'skip')=>runtime?runtime.execute(bytes,{kind:'callouts',ops,serialization},ctx,()=>PdfEditAdapter.drawProfessionalCallouts(bytes,ops,ctx.options?.abortSignal,serialization),mode,recovery):PdfEditAdapter.drawProfessionalCallouts(bytes,ops,ctx.options?.abortSignal,serialization),
  };
}
