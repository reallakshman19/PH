import { createExistingTextEditIntent } from '@/core/existing-text/model';
import { planScopedRowSlots } from '@/core/existing-text/scopedRowSlots';
import type { ExistingTextSpan, ExistingTextEditIntent } from '@/core/existing-text/types';
import type { ExistingTextContentStreamReadResult } from '@/core/existing-text/provenanceTypes';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { resolveScopedFormRowSource } from './scopedFormRows';
import { planResolvedFormShow, applyExistingFormTextPlan } from './PdfLibExistingTextForms';

type Doc=import('pdf-lib').PDFDocument;
type Lib=Awaited<ReturnType<typeof pdfLib>>;

/** Reuse the original font-aware, clipping-aware single-show planner for
 * every changed slot. A failed slot leaves the whole original row untouched. */
export function planScopedFormRowReplacement(document:Doc,lib:Lib,root:ExistingTextContentStreamReadResult,
  span:ExistingTextSpan,intent:ExistingTextEditIntent,revision:string,signal?:AbortSignal) {
  if(intent.styleOverride||intent.regionReflow)throw Error('Use frame layout for changes to row style or width.');
  const {spans:runs,scope,records}=resolveScopedFormRowSource(document,lib,span,revision,signal,root);
  const slots=planScopedRowSlots(span.text,span.nativeRow!.map(member=>member.range),intent.replacementText);
  if(!slots.length)throw Error('The selected row is unchanged.');
  const plans=slots.map(slot=>{
    const run=runs[slot.index];
    const plan=planResolvedFormShow(document,lib,scope,records[slot.index],run,createExistingTextEditIntent(run,slot.replacement!));
    if(!plan)throw Error('A row slot requires the existing alternate edit route.');
    return {range:span.nativeRow![slot.index].range,plan};
  });
  const first=plans[0],p=first.plan;
  const measuredWidth=span.advanceWidthPt+plans.reduce((n,{plan})=>n+plan.fit.measuredReplacementWidthPt-plan.fit.measuredSourceWidthPt,0);
  const fit={...p.fit,sourceText:span.text,replacementText:intent.replacementText,
    measuredSourceWidthPt:span.advanceWidthPt,measuredReplacementWidthPt:measuredWidth,
    observedAdvancePt:span.advanceWidthPt,fontSizePt:span.fontSizePt,
    projectedReplacementAdvancePt:measuredWidth,overflowPt:0,atomicFragmentCount:plans.length,
    layoutAdvisory:'All changed physical slots retain their original cursor and shared Form ownership.'};
  return {first,plans,fit};
}
export function writeScopedFormRowReplacement(document:Doc,lib:Lib,row:ReturnType<typeof planScopedFormRowReplacement>,
  pageIndex:number,signal?:AbortSignal) {
  const {plan}=row.first;
  return applyExistingFormTextPlan({document,lib,leaf:plan.leaf,links:plan.links,
    patches:row.plans.map(({plan:p})=>({start:p.leaf.start,end:p.leaf.end,bytes:new TextEncoder().encode(p.payload)}))},pageIndex,signal);
}
