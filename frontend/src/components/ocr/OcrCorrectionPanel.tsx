/* eslint-disable react-hooks/set-state-in-effect */
import React from 'react';
import {
  Check,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { captureDocumentMutationOwner,isDocumentMutationOwnerCurrent } from '@/core/session/mutationOwner';
import { measuredWordReviewCrop } from '@/core/ocr/paddle-page-preview/wordCropReview';
import { PaddlePagePreviewPanel } from './PaddlePagePreviewPanel';
import { Button } from '@/components/ui/Button';
import type { OcrWord } from '@/core/ocr/types';
import {
  createOcrCorrection,
  getOcrCorrectionForTarget,
} from '@/core/ocr/ocrCorrections';
import { useShallow } from 'zustand/react/shallow';
import { useOcrStore } from '@/core/ocr/ocrStore';

export interface OcrCorrectionPanelProps {
  word: OcrWord | null;
  documentFingerprint?: string | null;
  sourcePdfBytes?:Uint8Array|null;
  onSaved?: () => void;
  onDeleted?: () => void;
}

export const OcrCorrectionPanel: React.FC<OcrCorrectionPanelProps> = ({
  word,
  documentFingerprint,
  sourcePdfBytes,
  onSaved,
  onDeleted,
}) => {
  const store = useOcrStore(useShallow((state) => ({
    correctedResult: state.correctedResult,
    corrections: state.corrections,
    deleteOcrCorrectionForTarget: state.deleteOcrCorrectionForTarget,
    documentFingerprint: state.documentFingerprint,
    upsertOcrCorrection: state.upsertOcrCorrection,
  })));

  const effectiveDocumentFingerprint =
    documentFingerprint
    ?? store.documentFingerprint
    ?? store.correctedResult?.documentFingerprint
    ?? null;

  const existingCorrection = React.useMemo(() => {
    if (!word || !effectiveDocumentFingerprint) return null;

    return getOcrCorrectionForTarget(store.corrections, {
      documentFingerprint: effectiveDocumentFingerprint,
      pageIndex: word.pageIndex,
      targetId: word.id,
    });
  }, [
    effectiveDocumentFingerprint,
    store.corrections,
    word,
  ]);

  const [correctedText, setCorrectedText] = React.useState('');
  const [cropMargin,setCropMargin]=React.useState(0);

  React.useEffect(() => {
    if (!word) {
      setCorrectedText('');
      return;
    }

    setCorrectedText(existingCorrection?.correctedText ?? word.text);
  }, [
    existingCorrection?.correctedText,
    word,
  ]);

  const crop=React.useMemo(()=>word&&effectiveDocumentFingerprint&&sourcePdfBytes?.length?measuredWordReviewCrop(store.correctedResult,effectiveDocumentFingerprint,word,cropMargin):undefined,[word,effectiveDocumentFingerprint,sourcePdfBytes,store.correctedResult,cropMargin]);
  const region=React.useMemo(()=>word&&crop?{id:word.id,bbox:crop}:undefined,[word,crop]);
  const sourceOwner=React.useMemo(()=>({owner:captureDocumentMutationOwner(),word,sourcePdfBytes,effectiveDocumentFingerprint}),[effectiveDocumentFingerprint,sourcePdfBytes,word]);
  if (!word) {
    return (
      <div
        className="rounded border border-slate-200 bg-white p-3 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400"
        data-testid="ocr-correction-empty"
      >
        Select a low-confidence OCR word to correct it.
      </div>
    );
  }

  const script=word.engineeringScriptAlternative?.originalText===word.text?word.engineeringScriptAlternative:undefined;
  const canSave = Boolean(
    effectiveDocumentFingerprint &&
    correctedText.trim() &&
    correctedText.trim() !== word.text,
  );

  const saveCorrection = () => {
    if (!effectiveDocumentFingerprint || !correctedText.trim()) {
      return;
    }

    const now = new Date().toISOString();

    store.upsertOcrCorrection(
      createOcrCorrection({
        id: existingCorrection?.id ?? `ocr-correction-${word.id}-${Date.now()}`,
        documentFingerprint: effectiveDocumentFingerprint,
        pageIndex: word.pageIndex,
        pageId:word.pageId,
        targetId: word.id,
        targetType: 'word',
        originalText: existingCorrection?.originalText ?? word.text,
        correctedText: correctedText.trim(),
        bbox: word.bbox,
        now,
      }),
    );

    onSaved?.();
  };

  const deleteCorrection = () => {
    if (!effectiveDocumentFingerprint) {
      return;
    }

    store.deleteOcrCorrectionForTarget({
      documentFingerprint: effectiveDocumentFingerprint,
      pageIndex: word.pageIndex,
      targetId: word.id,
    });

    setCorrectedText(word.text);
    onDeleted?.();
  };

  const resetInput = () => {
    setCorrectedText(word.text);
  };

  return (
    <div
      className="rounded border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-950"
      data-testid="ocr-correction-panel"
    >
      <div className="mb-2">
        <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
          OCR Correction
        </h4>
        <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
          Correct selected OCR text without mutating the raw OCR result.
        </p>
      </div>

      <div className="mb-2 grid grid-cols-2 gap-2 text-xs">
        <InfoTile
          label="Page"
          value={String(word.pageIndex + 1)}
        />
        <InfoTile
          label="Confidence"
          value={`${Math.round(word.confidence * 100)}%`}
        />
      </div>

      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
        Original OCR text
        <input
          className="mt-1 w-full rounded border border-slate-300 bg-slate-50 px-2 py-1 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          value={word.text}
          readOnly
          data-testid="ocr-correction-original"
        />
      </label>

      <label className="mt-2 block text-xs font-medium text-slate-700 dark:text-slate-300">
        Corrected text
        <input
          className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          value={correctedText}
          onChange={(event) => setCorrectedText(event.currentTarget.value)}
          data-testid="ocr-correction-input"
        />
      </label>

      {region&&<label className="block text-xs mt-2">Word crop margin <select aria-label="Word crop margin" value={cropMargin} onChange={e=>setCropMargin(Number(e.target.value))}><option value={0}>Exact word</option><option value={1}>Up to 1 pt</option><option value={2}>Up to 2 pt</option><option value={4}>Up to 4 pt</option></select><span className="ml-1">Limited by measured neighboring words and page bounds.</span></label>}
      {region&&sourcePdfBytes&&effectiveDocumentFingerprint&&<PaddlePagePreviewPanel documentFingerprint={effectiveDocumentFingerprint} pageIndex={word.pageIndex} pdfBytes={sourcePdfBytes} region={region}
        wordReview={{word,onPropose:setCorrectedText}} isSourceCurrent={()=>{const current=useOcrStore.getState();return isDocumentMutationOwnerCurrent(sourceOwner.owner)&&!current.sourceFingerprintMismatch&&JSON.stringify(measuredWordReviewCrop(current.correctedResult,effectiveDocumentFingerprint,word,cropMargin))===JSON.stringify(crop);}}/>}
      {script&&<div className="mt-2 rounded border border-slate-200 p-2 text-xs dark:border-slate-700">
        <p>Measured character positions suggest a raised or lowered digit. Verify the original source; the reading has not changed.</p>
        <Button type="button" size="sm" variant="ghost" onClick={()=>setCorrectedText(script.text)}>Review {script.text}</Button>
      </div>}

      {existingCorrection ? (
        <p
          className="mt-2 rounded bg-blue-50 px-2 py-1 text-[11px] text-blue-700 dark:bg-blue-950/40 dark:text-blue-300"
          data-testid="ocr-correction-existing"
        >
          Existing correction is applied to search and derived OCR output.
        </p>
      ) : null}

      {!effectiveDocumentFingerprint ? (
        <p
          className="mt-2 rounded bg-red-50 px-2 py-1 text-[11px] text-red-700 dark:bg-red-950/40 dark:text-red-300"
          data-testid="ocr-correction-missing-document"
        >
          Cannot save correction because no document fingerprint is active.
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          onClick={saveCorrection}
          disabled={!canSave}
          data-testid="ocr-correction-save"
        >
          <Check className="mr-1 h-3.5 w-3.5" />
          Save
        </Button>

        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={resetInput}
          data-testid="ocr-correction-reset"
        >
          <RotateCcw className="mr-1 h-3.5 w-3.5" />
          Reset
        </Button>

        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={deleteCorrection}
          disabled={!existingCorrection}
          data-testid="ocr-correction-delete"
        >
          <Trash2 className="mr-1 h-3.5 w-3.5" />
          Delete
        </Button>
      </div>
    </div>
  );
};

function InfoTile({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="rounded border border-slate-200 bg-slate-50 px-2 py-1 dark:border-slate-800 dark:bg-slate-900">
      <div className="text-[10px] uppercase tracking-wide text-slate-500">
        {label}
      </div>
      <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
        {value}
      </div>
    </div>
  );
}
