import { scanPsIsonoteReferences, planPsIsonoteCallouts } from '../psIsonote/psIsonoteRecipe';
import { resolveFindTagMappings } from '../psIsonote/workflowFindTag';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';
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
  if (step.op !== 'place_isonote_batch') throw new Error('Expected an ISO Note batch.');
  const signal = ctx.options?.abortSignal;
  try {
    const warnings: string[] = [];
    let placements = step.placements;
    if (step.findTag) {
      const config=step.findTag;
      const {mappings,warnings:mappingWarnings}=resolveFindTagMappings(config,ctx.donorFiles,signal);
      warnings.push(...mappingWarnings);
      if(!mappings.length)return {status:'warning',message:'No usable Find and Tag mappings. '+warnings.join('; '),sideEffects:[]};
      const scan=await scanPsIsonoteReferences(state.workingBytes,mappings,{
        selector:config.selector,currentPage:state.currentPage??ctx.currentPage,selectedPages:state.selectedPages,
        skipExisting:config.skipExisting,recognition:config.recognition,signal,continueOnPageError:true,
      });
      warnings.push(...(scan.warnings??[]));
      if(scan.missingPsNumbers.length)warnings.push('Not found: '+scan.missingPsNumbers.join(', '));
      if(scan.staleExisting.length)warnings.push(scan.staleExisting.length+' existing callouts have changed mappings; retained.');
      const planned=planPsIsonoteCallouts(scan,config.layout);
      placements=planned.flatMap(item=>{
        if(item.layoutStatus!=='placed'||!item.professionalModel){
          warnings.push('Page '+item.pageNumber+': '+item.psNo+' has no clear placement; mapping retained.');
          return [];
        }
        return [{pageNumber:item.pageNumber,callout:item.professionalModel,mappingHash:item.mappingHash}];
      });
      if(!placements.length)return {status:'warning',message:'No new callouts placed. '+scan.skippedExisting.length+' already present. '+warnings.join('; '),sideEffects:[]};
    }
    const expectedMarkers=placements.flatMap(({callout,pageNumber,mappingHash})=>{
      if(!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>state.pageCount){
        warnings.push('Page '+pageNumber+': callout target unavailable.');return [];
      }
      return [{psNo:callout.psNo,occurrenceId:callout.id,mappingHash,professionalModel:callout,visibleNoteText:callout.note,pageNumber}];
    });
    let candidate=state.workingBytes;
    const applied:typeof expectedMarkers=[];
    async function writeGroup(group:typeof expectedMarkers):Promise<void>{
      if(!group.length)return;
      throwIfAborted(signal,'Find and Tag write');
      try{
        candidate=await PdfEditAdapter.drawProfessionalCallouts(candidate,group.map(marker=>({
          callout:marker.professionalModel,pages:[marker.pageNumber-1],marker:versionedMarkerForOccurrence(marker),markerEnd:ISO_NOTE_CONTENT_END,
        })),signal);
        applied.push(...group);
      }catch(error){
        throwIfAborted(signal,'Find and Tag write');
        if(group.length===1){warnings.push('Page '+group[0].pageNumber+': '+group[0].psNo+' not written: '+String(error));return;}
        const middle=Math.floor(group.length/2);
        await writeGroup(group.slice(0,middle));await writeGroup(group.slice(middle));
      }
    }
    await writeGroup(expectedMarkers);
    if(!applied.length)return {status:'warning',message:'No callouts written. '+warnings.join('; '),sideEffects:[]};
    try{
      const verification=await verifyPsIsonoteOutput({outputBytes:candidate,outputDocumentKey:null,expectedPageCount:state.pageCount,expectedMarkers:applied,requirePairedNote:true,signal});
      if(!verification.verified)warnings.push('Post-write check: '+verification.diagnostics.map(d=>d.message).join('; '));
    }catch(error){throwIfAborted(signal,'Find and Tag verification');warnings.push('Post-write check unavailable: '+String(error));}
    return resultWithBytes(warnings.length?'warning':'success','Placed '+applied.length+' callout(s). '+warnings.join('; '),candidate);
  } catch (error) {
    return { status: 'error', message: error instanceof Error ? error.message : String(error), sideEffects: [] };
  }
});
