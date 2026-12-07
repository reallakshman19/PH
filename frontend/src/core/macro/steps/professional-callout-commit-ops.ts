import {WorkflowCalloutWriter} from '../workers/calloutWriteClient';
import {exactPrefix} from '../workers/calloutWriteProtocol';
import { scanPsIsonoteReferences, planPsIsonoteCallouts } from '../psIsonote/psIsonoteRecipe';
import { resolveFindTagMappings } from '../psIsonote/workflowFindTag';
import { throwIfAborted, isOperationCancelledError } from '@/core/cancellation/operationCancellation';
import {getMacroExecutionBudget,MacroResourceLimitError} from '../resourceBudget';
import { PdfEditAdapter } from '../../../adapters/pdf-edit/PdfEditAdapter';
import { verifyProfessionalCalloutOutput } from '../../annotation-verification/output-verifier';
import { verifyPsIsonoteOutput } from '../psIsonote/psIsonoteVerification';
import { ISO_NOTE_CONTENT_END, versionedMarkerForOccurrence } from '../psIsonote/psIsonoteIdentity';
import { macroRegistry } from '../registry';
import type {
  MacroMutableState,
  SideEffect,
  StepResult,
} from '../registry';
import type {
  MacroExecutionContext,
  MacroStep,
} from '../types';
import {
  resolvePageSelector,
  toZeroBasedPageIndices,
} from './page-ops';

type PlaceProfessionalCalloutStep = Extract<
  MacroStep,
  { op: 'place_professional_callout' }
>;

function resultWithBytes(
  status: StepResult['status'],
  message: string,
  bytes: Uint8Array,
): StepResult {
  const sideEffects: SideEffect[] = [
    {
      type: 'bytes_updated',
      bytes,
    },
    {
      type: 'log',
      message,
    },
  ];

  return {
    status,
    message,
    sideEffects,
  };
}

function resolvePages(
  step: PlaceProfessionalCalloutStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): number[] {
  return resolvePageSelector(
    step.selector ?? { mode: 'selected' },
    {
      pageCount: state.pageCount,
      selectedPages: state.selectedPages,
      currentPage: state.currentPage ?? ctx.currentPage,
    },
  );
}

/**
 * Authoritative committed-callout executor.
 *
 * A committed PS/ISONOTE callout is written once into candidate PDF bytes. Editable
 * review overlays belong to the pre-commit review lifecycle and must not be created
 * by this executor. This is the only production professional-callout mutation.
 */
export async function executeCommittedProfessionalCallout(
  step: PlaceProfessionalCalloutStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    const pages = resolvePages(step, ctx, state);

    if (pages.length === 0) {
      const message = 'No pages matched place_professional_callout selector.';
      return {
        status: 'warning',
        message,
        sideEffects: [{ type: 'log', message }],
      };
    }

    const updatedBytes = await PdfEditAdapter.drawProfessionalCallout(
      state.workingBytes,
      {
        pages: toZeroBasedPageIndices(pages),
        callout: step.callout,
        signal: ctx.options?.abortSignal,
      },
    );

    try {
      const verificationReport = await verifyProfessionalCalloutOutput(
        updatedBytes,
        [step.callout],
        pages,
        ctx.options?.abortSignal,
      );

      if (!verificationReport.passed) {
        const errors = [
          ...verificationReport.missingMarkerErrors,
          ...verificationReport.missingTextErrors,
          ...verificationReport.duplicateErrors,
          ...verificationReport.mismatchErrors,
        ].join('; ');
        const message =
          `Professional callout committed, but post-write verification failed: ${errors}`;

        // Preserve the generated candidate bytes. Complete PS/ISONOTE verification
        // remains authoritative after the recipe's later marker-writing steps.
        return resultWithBytes('warning', message, updatedBytes);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const message =
        `Professional callout committed; immediate text verification was unavailable: ${detail}`;

      return resultWithBytes('warning', message, updatedBytes);
    }

    return resultWithBytes(
      'success',
      `Placed professional vector callout on ${pages.length} page(s)`,
      updatedBytes,
    );
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
      sideEffects: [],
    };
  }
}

/** Register the authoritative committed-callout executor. */
export function registerCommittedProfessionalCallout(): void {
  macroRegistry.register(
    'place_professional_callout',
    executeCommittedProfessionalCallout,
    { override: true },
  );
}

registerCommittedProfessionalCallout();

macroRegistry.register('place_isonote_batch', async (step, ctx, state) => {
  if (step.op !== 'place_isonote_batch') throw new Error('Expected a Find and Tag batch.');
  const signal = ctx.options?.abortSignal;
  // Direct preplanned placements retain their existing adapter contract.
  const config=step.findTag;
  const worker=config&&(config.mutationMode??'worker')==='worker'?new WorkflowCalloutWriter():undefined;
  try {
    const warnings: string[] = [];
    let workerUnavailable=false;
    let fullRewriteReported=false;
    const budget=getMacroExecutionBudget(ctx);
    type Placement=NonNullable<typeof step.placements>[number];
    function markersFor(placements:readonly Placement[]){
    const expectedMarkers=placements.flatMap(({callout,pageNumber,mappingHash})=>{
      if(!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>state.pageCount){
        warnings.push('Page '+pageNumber+': callout target unavailable.');return [];
      }
      return [{psNo:callout.psNo,occurrenceId:callout.id,mappingHash,professionalModel:callout,visibleNoteText:callout.note,pageNumber}];
    });
      return expectedMarkers;
    }
    type ExpectedMarker=ReturnType<typeof markersFor>[number];
    let candidate=state.workingBytes;
    let appliedCount=0;
    let verifiedCount=0;
    let malformedCount=0;
    async function writeGroup(group:ExpectedMarker[]):Promise<void>{
      if(!group.length)return;
      throwIfAborted(signal,'Find and Tag write');
      const before=candidate;
      try{
        const ops=group.map(marker=>({callout:marker.professionalModel,pages:[marker.pageNumber-1],marker:versionedMarkerForOccurrence(marker),markerEnd:ISO_NOTE_CONTENT_END}));
        const serialization=config?.serialization??(config?'incremental':'full');
        let next:Uint8Array|undefined;
        if(worker&&!workerUnavailable){
          try{const task=worker.write(before,ops,serialization,signal);next=(await (budget?budget.run(task,'PDF mutation worker',()=>worker.dispose()):task)).bytes;}
          catch(error){throwIfAborted(signal,'Find and Tag worker');if(isOperationCancelledError(error)||error instanceof MacroResourceLimitError)throw error;workerUnavailable=true;warnings.push('PDF worker unavailable: '+String(error));if(config?.workerRecovery==='skip'){warnings.push('Configured worker-only execution retained completed groups; current group not written.');return;}}
        }
        if(!next&&workerUnavailable&&config?.workerRecovery==='skip')return;
        next??=await PdfEditAdapter.drawProfessionalCallouts(before,ops,signal,serialization);
        if(serialization==='incremental'&&!fullRewriteReported&&!exactPrefix(before,next)){fullRewriteReported=true;warnings.push('Incremental serialization unavailable for this PDF; full native rewrite used.');}
        // A marker without the intended visible note would suppress later
        // Find and Tag retries. Isolate only the malformed writes; keep good ones.
        let verification:Awaited<ReturnType<typeof verifyPsIsonoteOutput>>|undefined;
        try{verification=await verifyPsIsonoteOutput({outputBytes:next,outputDocumentKey:null,expectedPageCount:state.pageCount,expectedMarkers:group,requirePairedNote:true,signal});}
        catch(error){throwIfAborted(signal,'Find and Tag verification');warnings.push('Post-write check unavailable: '+String(error));}
        const inspectionUnavailable=verification?.diagnostics.some(d=>d.code==='PS_ISONOTE_OUTPUT_OPEN_FAILED');
        const definiteFailure=verification?.diagnostics.some(d=>d.code==='PS_ISONOTE_OUTPUT_PAGE_COUNT_MISMATCH'||(!inspectionUnavailable&&(d.code==='PS_ISONOTE_CALLOUT_TEXT_MISSING'||d.code==='PS_ISONOTE_MARKER_DUPLICATE'||d.code==='PS_ISONOTE_MARKER_MISSING')));
        if(definiteFailure){
          if(group.length===1){malformedCount++;warnings.push('Find and Tag output did not verify for '+group[0].psNo+': '+verification!.diagnostics.map(d=>d.message).join('; '));return;}
          const middle=Math.floor(group.length/2);await writeGroup(group.slice(0,middle));await writeGroup(group.slice(middle));return;
        }
        if(verification&&!verification.verified)warnings.push('Post-write check: '+verification.diagnostics.map(d=>d.message).join('; '));
        // Observe the completed group before starting the next one. Do not
        // mutate the parent state here; the normal step commit still owns it.
        budget?.afterStep(state,[{type:'bytes_updated',bytes:next}]);
        candidate=next;appliedCount+=group.length;
        if(verification?.verified)verifiedCount+=group.length;
        ctx.options?.__onCommittedStep?.({...state,workingBytes:candidate});
      }catch(error){
        throwIfAborted(signal,'Find and Tag write');
        if(isOperationCancelledError(error)||error instanceof MacroResourceLimitError)throw error;
        if(group.length===1){warnings.push('Page '+group[0].pageNumber+': '+group[0].psNo+' not written: '+String(error));return;}
        const middle=Math.floor(group.length/2);
        await writeGroup(group.slice(0,middle));await writeGroup(group.slice(middle));
      }
    }

    async function writePlacements(placements:readonly Placement[]){
      const expectedMarkers=markersFor(placements);
    // Empty visible primitives are a definite malformed operation, not a
    // verification availability issue. Never write its hidden marker.
    const usable=expectedMarkers.filter(marker=>{
      if(marker.professionalModel.primitives.some(p=>p.type==='text'&&p.text.trim()))return true;
      malformedCount++;warnings.push('Find and Tag output did not verify for '+marker.psNo+': no visible text primitives.');return false;
    });
    const requested=step.findTag?.writeBatchSize;
    const batchSize=typeof requested==='number'&&Number.isFinite(requested)&&requested>=0?Math.floor(requested):100;
    if(batchSize===0)await writeGroup(usable);
    else for(let start=0;start<usable.length;start+=batchSize){
      try{await writeGroup(usable.slice(start,start+batchSize));}
      catch(error){
        if(error instanceof MacroResourceLimitError&&error.code==='MACRO_WORKING_PDF_BYTES_EXCEEDED'){
          warnings.push('Remaining group not written: '+error.message+'; completed groups retained.');continue;
        }
        throw error;
      }
    }

    }
    if(step.findTag){
      const config=step.findTag;
      const {mappings,warnings:mappingWarnings}=resolveFindTagMappings(config,ctx.donorFiles,signal);
      warnings.push(...mappingWarnings);
      if(!mappings.length)return {status:'warning',message:'No usable Find and Tag mappings. '+warnings.join('; '),sideEffects:[]};
      let skipped=0;
      let scan:Awaited<ReturnType<typeof scanPsIsonoteReferences>>;
      try{scan=await scanPsIsonoteReferences(state.workingBytes,mappings,{
        selector:config.selector,currentPage:state.currentPage??ctx.currentPage,selectedPages:state.selectedPages,
        skipExisting:config.skipExisting,recognition:config.recognition,ocr:config.ocr,ocrCache:ctx.options?.__findOcrCache,signal,continueOnPageError:true,
        scanBatchPages:config.scanBatchPages??16,
        onScanBatch:async batch=>{
          warnings.push(...(batch.warnings??[]));skipped+=batch.skippedExisting.length;
          if(batch.staleExisting.length)warnings.push(batch.staleExisting.length+' existing callouts have changed mappings; retained.');
          const placements=planPsIsonoteCallouts(batch,config.layout).flatMap(item=>{
            if(!item.professionalModel){warnings.push('Page '+item.pageNumber+': '+item.psNo+' has no usable placement; mapping retained.');return [];}
            if(item.layoutStatus!=='placed')warnings.push('Page '+item.pageNumber+': '+item.psNo+' used fallback placement; inspect possible overlap.');
            return [{pageNumber:item.pageNumber,callout:item.professionalModel,mappingHash:item.mappingHash}];
          });
          await writePlacements(placements);
        },
      });
      }catch(error){
        throwIfAborted(signal,'Find and Tag scan');
        if(isOperationCancelledError(error)||error instanceof MacroResourceLimitError||!appliedCount)throw error;
        return resultWithBytes('warning','Retained '+appliedCount+' completed callout(s); later scan was interrupted: '+String(error)+' '+warnings.join('; '),candidate);
      }
      if(scan.missingPsNumbers.length)warnings.push('Not found: '+scan.missingPsNumbers.join(', '));
      if(!appliedCount&&skipped)warnings.push(skipped+' callout(s) already present.');
    }else await writePlacements(step.placements??[]);
    if(!appliedCount)return {status:malformedCount?'error':'warning',message:'No callouts written. '+warnings.join('; '),sideEffects:[]};
    const message=verifiedCount===appliedCount?'Placed and verified '+appliedCount+' callout(s).':'Placed '+appliedCount+' callout(s); '+verifiedCount+' verified.';
    return resultWithBytes(warnings.length?'warning':'success',message+(warnings.length?' '+warnings.join('; '):''),candidate);
  } catch (error) {
    throwIfAborted(signal,'Find and Tag');
    if(isOperationCancelledError(error)||error instanceof MacroResourceLimitError)throw error;
    return { status: 'error', message: error instanceof Error ? error.message : String(error), sideEffects: [] };
  }finally{worker?.dispose();}
});
