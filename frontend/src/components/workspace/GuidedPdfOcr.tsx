import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { SourceRegion, SourceRegionOcrProfile } from '@/core/engineering-workspace/sourceRegions';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { openCompletedSourceRegionOcr } from '@/core/ocr/sourceRegionOcrRequest';
import { GuidedRegionOcr, guidedOcrLabels } from './GuidedRegionOcr';

const choices: readonly SourceRegionOcrProfile[] = ['clean-text','ruled-table','equation','low-contrast'];
const descriptions: Record<SourceRegionOcrProfile,string> = {
  'clean-text':'Read text from native PDF content or OCR.',
  'ruled-table':'Review rows and cells against the original ruled table.',
  equation:'Read text fragments and review a manual LaTeX draft.',
  'low-contrast':'Use image cleanup for faint or unevenly lit text.',
};

export function GuidedPdfOcr({document,page,owner,region,onBack,onRedraw,onHandoff}:{
  document:PDFDocumentProxy; page:PDFPageProxy; owner:DocumentMutationOwner; region:SourceRegion;
  onBack:()=>void; onRedraw:()=>void;
  /** Exit the focused workspace without stealing focus from the destination drawer. */
  onHandoff?:()=>void;
}) {
  const fieldName=useId();
  const formId=useId();
  const heading=useRef<HTMLHeadingElement>(null);
  const [profile,setProfile]=useState<SourceRegionOcrProfile>(region.ocrProfile??'clean-text');
  const [reading,setReading]=useState(false);
  const [error,setError]=useState('');
  const selected=useMemo(()=>({...region,ocrProfile:profile}),[region,profile]);
  useEffect(()=>{if(!reading)heading.current?.focus({preventScroll:true});},[reading]);

  function start(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!isDocumentMutationOwnerCurrent(owner)||page.pageNumber!==region.pageNumber){
      setError('The source PDF changed. Select the region again.');
      return;
    }
    setReading(true);
  }

  if(reading)return <GuidedRegionOcr document={document} page={page} owner={owner} region={selected}
    backLabel="Back to PDF" onBack={onBack} onRedraw={onRedraw} allowTextCorrection
    onChangeReading={()=>setReading(false)}
    onOpenInOcrPane={(initialResult,initialLatex,initialSettings)=>{
      if(!isDocumentMutationOwnerCurrent(owner)||page.pageNumber!==selected.pageNumber)return;
      (onHandoff??onBack)();
      openCompletedSourceRegionOcr({document,page,owner,region:selected,initialResult,initialLatex,initialSettings});
    }} />;

  return <section aria-label="Region based OCR" className="document-review-surface flex min-h-0 flex-1 flex-col overflow-hidden p-3">
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <button type="button" className="document-review-button rounded border px-3 py-2 text-sm" onClick={onBack}>Back to PDF</button>
      <h2 ref={heading} tabIndex={-1} className="mr-auto font-semibold">Region based OCR · Page {region.pageNumber}</h2>
      <button type="button" className="document-review-button rounded border px-3 py-2 text-sm" onClick={onRedraw}>Redraw region</button>
    </div>
    <form id={formId} onSubmit={start} className="mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto">
      <p className="text-sm">Read only the selected area. Review the result before copying it or explicitly sending it to another tool.</p>
      <fieldset className="grid gap-2 @md:grid-cols-2 @3xl:grid-cols-4">
        <legend className="mb-2 text-sm font-semibold">What would you like to read?</legend>
        {choices.map(value=><label key={value} className="flex min-w-0 cursor-pointer items-start gap-2 rounded border p-3 text-sm has-checked:border-blue-600 dark:border-slate-700">
          <input className="mt-1" type="radio" name={fieldName} value={value} checked={profile===value}
            aria-label={guidedOcrLabels[value]} onChange={()=>{setProfile(value);setError('');}} />
          <span><strong className="block">{guidedOcrLabels[value]}</strong>{descriptions[value]}</span>
        </label>)}
      </fieldset>
    </form>
    <div className="mt-3 shrink-0 space-y-2 border-t pt-3 dark:border-slate-700">
      {error&&<p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      <button type="submit" form={formId} className="rounded bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800">Read this area</button>
    </div>
  </section>;
}
