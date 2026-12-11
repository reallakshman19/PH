import React from 'react';
import { Button } from '@/components/ui/Button';
import type { PaddlePagePreviewResult } from '@/core/ocr/paddle-page-preview/paddlePagePreview';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { reviewedReadingCorrection } from '@/core/ocr/paddle-page-preview/reviewReadingCorrection';
import type { OcrLineReadingPair } from '@/core/ocr/paddle-page-preview/compareOcrLineReadings';
import { reviewLineCrop } from '@/core/ocr/paddle-page-preview/reviewLineCrop';
import { compareOcrLineReadings } from '@/core/ocr/paddle-page-preview/compareOcrLineReadings';
import {sourceCropImage} from '@/core/ocr/paddle-page-preview/sourceCropImage';
import { wordCropAlternative } from '@/core/ocr/paddle-page-preview/wordCropReview';
import type { OcrPageResult,OcrWord } from '@/core/ocr/types';
import type { PdfRect } from '@/core/writer-v2/types';

export type PaddlePagePreviewPanelProps = {
  documentFingerprint: string;
  pageIndex: number;
  region?: { id: string; bbox: PdfRect };
  disabled?: boolean;
  isSourceCurrent?: () => boolean;
  primaryPage?: OcrPageResult;
  wordReview?:{word:OcrWord;onPropose:(text:string)=>void};
} & (
  | { pdfBytes: Uint8Array; loadPdfBytes?: never }
  | { pdfBytes?: never; loadPdfBytes: (signal: AbortSignal) => Promise<Uint8Array> }
);

type PreviewState = { source: symbol } & (
  | { kind: 'running' | 'canceled' }
  | { kind: 'error'; message: string }
  | { kind: 'complete'; result: PaddlePagePreviewResult; crop?: PdfRect }
);

export function PaddlePagePreviewPanel({
  documentFingerprint,
  pageIndex,
  pdfBytes,
  loadPdfBytes,
  region,
  disabled = false,
  isSourceCurrent,
  primaryPage,
  wordReview,
}: PaddlePagePreviewPanelProps) {
  const source = React.useMemo(() => ({
    key: Symbol(),
    input: { documentFingerprint, pageIndex, ...(region && { region: { ...region.bbox } }) },
    loadPdfBytes,
    pdfBytes,
    disabled,
  }), [documentFingerprint, pageIndex, pdfBytes, loadPdfBytes, region, disabled]);
  const [state, setState] = React.useState<PreviewState | null>(null);
  const [cropDpi,setCropDpi]=React.useState(300);
  const [cropImage,setCropImage]=React.useState<{source:symbol;url:string}|null>(null);
  const [correctionNotice,setCorrectionNotice]=React.useState<{source:symbol;text:string}|null>(null);
  const active = React.useRef<AbortController | null>(null);
  const preview = state?.source === source.key ? state : null;

  const abortActive = React.useCallback(() => {
    const controller = active.current;
    active.current = null;
    controller?.abort();
  }, []);

  React.useLayoutEffect(() => abortActive, [source, abortActive]);

  const runPreview = async (crop?:PdfRect,selectedWordCrop=false) => {
    if (source.disabled || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setCropImage(null);
    setState({ source: source.key, kind: 'running' });

    try {
      if (isSourceCurrent?.() === false) throw new Error('The source PDF changed.');
      const { runPaddlePagePreview } = await import('@/core/ocr/paddle-page-preview/paddlePagePreview');
      controller.signal.throwIfAborted();
      const bytes = source.pdfBytes ?? await source.loadPdfBytes?.(controller.signal);
      controller.signal.throwIfAborted();
      if (!bytes?.byteLength) throw new Error('The original PDF bytes are unavailable.');
      const selected=crop??source.input.region;
      const result = await runPaddlePagePreview({ ...source.input, ...(selected?{region:selected,...(cropDpi!==300?{cropDpi}:{})}:{}), pdfBytes: bytes, signal: controller.signal, ...(selectedWordCrop&&selected&&wordReview?{selectedWordCrop:true}:{}), ...(selected&&wordReview?{onCropRaster:(raster:Uint8Array)=>{
        if(active.current!==controller||controller.signal.aborted||isSourceCurrent?.()===false)return;
        const url=sourceCropImage(raster);if(url)setCropImage({source:source.key,url});
      }}:{}) });
      if (active.current !== controller || controller.signal.aborted) return;
      if (isSourceCurrent?.() === false) throw new Error('The source PDF changed before the comparison finished.');
      if (result.pageIndex !== source.input.pageIndex) {
        throw new Error('The preview returned a different page.');
      }
      setState({ source: source.key, kind: 'complete', result, crop });
    } catch (error) {
      if (active.current === controller && !controller.signal.aborted) {
        const message = error instanceof Error && error.message ? error.message : 'Try again.';
        setState({ source: source.key, kind: 'error', message });
      }
    } finally {
      if (active.current === controller) active.current = null;
    }
  };

  const applyReading=(pair:OcrLineReadingPair)=>{
    const store=useOcrStore.getState();
    if(source.disabled||active.current||store.sourceFingerprintMismatch||isSourceCurrent?.()===false){
      setCorrectionNotice({source:source.key,text:'Source changed. Reopen the current OCR reading before correcting it.'});return;
    }
    const correction=reviewedReadingCorrection({raw:store.result,current:store.correctedResult,documentFingerprint,pageIndex,pair,
      corrections:store.corrections,id:crypto.randomUUID()});
    if(!correction){setCorrectionNotice({source:source.key,text:'This reading has no unique current prose or table-cell owner, or has other edits. Use the existing word, block or table review to correct it.'});return;}
    store.upsertOcrCorrection(correction);
    const applied=useOcrStore.getState().corrections.some(c=>c.id===correction.id&&c.correctedText===correction.correctedText);
    setCorrectionNotice({source:source.key,text:applied?'Reading saved as an editable OCR correction. Original source retained.':'Source changed; correction was not saved.'});
  };
  const result = preview?.kind === 'complete' ? preview.result : null;
  const resultText = result?.lines.join('\n');
  const wordAlternative=result&&wordReview?wordCropAlternative(result,wordReview.word,region?.bbox):undefined;
  const retryCrop=preview?.kind==='complete'?preview.crop:undefined;
  const comparison=React.useMemo(()=>!wordReview&&result?.positionedLines?compareOcrLineReadings(primaryPage,pageIndex,result.positionedLines,retryCrop??region?.bbox,Boolean(retryCrop??region?.bbox)):undefined,[primaryPage,pageIndex,result,region,retryCrop,wordReview]);
  const disagreements=comparison?.pairs.filter(pair=>!pair.agrees)??[];
  const targetLabel = wordReview?'selected word':region ? 'area' : `page ${pageIndex + 1}`;
  const noTextLocation = result?.inputScope === 'image-regions' ? 'in the scanned image regions'
    : region ? 'in this area' : 'on this page';

  return (
    <section
      aria-label="PaddleOCR text comparison"
      className="space-y-2 rounded border border-slate-200 p-3 text-xs dark:border-slate-800"
    >
      <h4 className="font-semibold">PaddleOCR text comparison</h4>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1">Crop resolution
          <select aria-label="PaddleOCR crop resolution" value={cropDpi} disabled={disabled||preview?.kind==='running'} onChange={event=>setCropDpi(Number(event.target.value))} className="rounded border border-slate-300 bg-transparent p-1 dark:border-slate-700">
            <option value={300}>300 DPI</option><option value={450}>450 DPI</option><option value={600}>600 DPI</option>
          </select>
        </label>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled || preview?.kind === 'running'}
          onClick={() => void runPreview()}
        >
          Compare {targetLabel} with PaddleOCR
        </Button>
        {wordReview&&region&&<Button type="button" size="sm" variant="secondary" disabled={disabled||preview?.kind==='running'} onClick={()=>void runPreview(undefined,true)}>Read complete word crop</Button>}
        {preview?.kind === 'running' && (
          <Button type="button" size="sm" variant="secondary" onClick={() => {
            abortActive();
            setState({ source: source.key, kind: 'canceled' });
          }}>
            Cancel PaddleOCR preview
          </Button>
        )}
      </div>
      {cropImage?.source===source.key&&<figure className="rounded border border-slate-200 p-2 dark:border-slate-700">
        <img src={cropImage.url} alt="Rendered original source word crop" className="max-w-full max-h-48 object-contain bg-white"/>
        <figcaption>Original source pixels used for this recognition attempt. Verify signs and symbols here even if recognition fails.</figcaption>
      </figure>}
      {preview?.kind === 'running' && <p role="status">Reading {targetLabel} with PaddleOCR…</p>}
      {preview?.kind === 'canceled' && <p role="status">PaddleOCR preview canceled.</p>}
      {preview?.kind === 'error' && <p role="alert">PaddleOCR preview failed. {preview.message}</p>}
      {result?.status === 'partial' && <p role="status">PaddleOCR returned a partial result.</p>}
      {result?.status === 'no-text-detected' && <p role="status">PaddleOCR detected no text {noTextLocation}.</p>}
      {result && (
        <p className="text-slate-600 dark:text-slate-400">
          {result.selectedWordCrop?'Complete selected crop (user-provided geometry; detector bypassed)':retryCrop?'Selected source line crop':result.inputScope === 'image-regions' ? 'Scanned image regions only' : 'Original pixels'}
          {' · '}{result.rasterWidth} × {result.rasterHeight} px · Review only
        </p>
      )}
      {correctionNotice?.source===source.key&&<p role="status">{correctionNotice.text}</p>}
      {comparison && (
        <section aria-label="OCR line reading differences" className="space-y-2 border-t border-slate-200 pt-2 dark:border-slate-700">
          <p className="font-medium">Matched source lines: {comparison.pairs.length} · Different readings: {disagreements.length}</p>
          <p className="text-slate-600 dark:text-slate-400">Unmatched current: {comparison.unmatchedPrimary} · Unmatched PaddleOCR: {comparison.unmatchedAlternate}. Matching readings are not proof of accuracy. Readings change only when you explicitly save a correction.</p>
          {disagreements.length>0&&<div className="max-h-64 overflow-auto space-y-2">
            {disagreements.map(pair=>{const {primary,alternate}=pair;const crop=reviewLineCrop(pair,region?.bbox);return <div key={primary.id} className="grid grid-cols-2 gap-2 rounded border border-amber-200 p-2 dark:border-amber-800">
              <div className="min-w-0 break-words"><span className="font-semibold">Current reading</span><p className="whitespace-pre-wrap">{primary.text}</p></div>
              <div className="min-w-0 break-words"><span className="font-semibold">PaddleOCR</span><p className="whitespace-pre-wrap">{alternate.text}</p></div>
              {crop&&<Button type="button" size="sm" variant="secondary" disabled={disabled||preview?.kind==='running'} onClick={()=>void runPreview(crop)}>Re-read source line at {cropDpi} DPI</Button>}
              <Button type="button" size="sm" variant="secondary" disabled={disabled||preview?.kind==='running'} onClick={()=>applyReading(pair)}>Use alternate as correction</Button>
            </div>;})}
          </div>}
        </section>
      )}
      {wordAlternative&&wordReview&&<Button type="button" size="sm" variant="secondary" onClick={()=>{if(isSourceCurrent?.()!==false)wordReview.onPropose(wordAlternative);}}>Review word reading {wordAlternative}</Button>}
      {resultText && (
        <pre
          aria-label="PaddleOCR recognized text"
          className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-2 dark:bg-slate-900"
        >
          {resultText}
        </pre>
      )}
    </section>
  );
}
