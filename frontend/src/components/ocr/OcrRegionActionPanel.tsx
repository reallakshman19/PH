/* eslint-disable react-hooks/set-state-in-effect */
import React from 'react';
import {
  FileText,
  Play,
  Send,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import type { OcrDiagnostic } from '@/core/ocr/types';
import { OCR_AREA_CLEANUP_CHOICES, OCR_AREA_CLEANUP_LABELS, planOcrArea, type OcrAreaRasterSettings } from '@/core/ocr/ocrAreaProcessing';
import type { OcrExecutionPolicy } from '@/core/ocr/ocrExecutionPolicy';
import { scopedOcrWords } from '@/core/ocr/guidedRegionGeometry';
import type { OcrEnginePageInput } from '@/core/ocr/engines/ocrEngineContract';
import { defaultOcrEngineRegistry } from '@/core/ocr/engines/ocrEngineRegistry';
import type { OcrRegion, OcrRegionExportMark, OcrRegionResult } from '@/core/ocr/ocrRegionModel';
import {
  confirmOcrRegionLatex,
  findOcrEquationDraftForRegion,
  isOcrRegionResolvedEquation,
  isOcrRegionImageCleanup,
  updateOcrRegionImageCleanup,
  updateOcrRegionExportMark,
  updateOcrRegionLatexDraft,
} from '@/core/ocr/ocrRegionModel';
import type { OcrRegionToWriterOptions } from '@/core/ocr/ocrRegionToWriter';
import {
  inferWriterOutputModeFromRegion,
  runOcrRegion,
} from '@/core/ocr/ocrRegionRunner';
import { ocrRegionResultToWriterElement } from '@/core/ocr/ocrRegionToWriter';
import { renderToSvg } from '@/adapters/equation/MathJaxAdapter';
import EquationEditor from './EquationEditor';
import { useShallow } from 'zustand/react/shallow';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { useSessionStore } from '@/core/session/store';

export interface OcrRegionActionPanelProps {
  region: OcrRegion | null;
  processingPolicy?: OcrExecutionPolicy;
  canPrepareImage?: boolean;

  /**
   * Synchronous fallback input. Used when no async resolver is supplied.
   */
  pageInput: OcrEnginePageInput | null;

  /**
   * Async page-input resolver. Used for real PDF region rasterization.
   */
  resolvePageInput?: (region: OcrRegion, signal?: AbortSignal, rasterSettings?: OcrAreaRasterSettings) => Promise<{
    pageInput: OcrEnginePageInput;
    diagnostics?: OcrDiagnostic[];
    rasterized?: boolean;
    originalCrop?: Uint8Array;
  }>;

  onRegionResult?: (result: OcrRegionResult) => void;
  onUpdateRegion?: (region: OcrRegion) => void;
  onWriterElementCreated?: (element: WriterElementV2) => void;
}

export const OcrRegionActionPanel: React.FC<OcrRegionActionPanelProps> = ({
  region,
  processingPolicy,
  canPrepareImage = false,
  pageInput,
  resolvePageInput,
  onRegionResult,
  onUpdateRegion,
  onWriterElementCreated,
}) => {
  const store = useOcrStore(useShallow((state) => ({
    engineId: state.engineId,
    correctedResult: state.correctedResult,
    profileId: state.profileId,
    documentFingerprint: state.documentFingerprint,
    upsertOcrRegion: state.upsertOcrRegion,
  })));
  const [sessionDocumentKey, sessionRevisionId] = useSessionStore(useShallow(state => [state.documentKey, state.activeRevisionId]));
  const runGeneration = React.useRef(0);
  const activeController = React.useRef<AbortController | null>(null);
  const latestRegionRef = React.useRef(region);
  React.useEffect(() => {
    latestRegionRef.current = region;
  }, [region]);

  const [isRunning, setIsRunning] = React.useState(false);
  const [regionResult, setRegionResult] = React.useState<OcrRegionResult | null>(null);
  const [failure, setFailure] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const [inputDiagnostics, setInputDiagnostics] = React.useState<OcrDiagnostic[]>([]);
  const [imageReceipt, setImageReceipt] = React.useState<string>();
  const [originalCropUrl, setOriginalCropUrl] = React.useState<string>();
  React.useEffect(() => () => {
    if (originalCropUrl) URL.revokeObjectURL(originalCropUrl);
  }, [originalCropUrl]);
  const [outputMode, setOutputMode] = React.useState<OcrRegionToWriterOptions['outputMode']>('richTextBox');
  const [latexDraft, setLatexDraft] = React.useState<string>('');
  const [equationSvgHtml, setEquationSvgHtml] = React.useState<string>('');

  const persistRegion = React.useCallback((nextRegion: OcrRegion) => {
    if (onUpdateRegion) {
      onUpdateRegion(nextRegion);
    } else {
      store.upsertOcrRegion(nextRegion);
    }
  }, [onUpdateRegion, store]);

  React.useEffect(() => {
    // Retire results and raster work whenever their selection or processing inputs change.
    runGeneration.current += 1;
    activeController.current?.abort('OCR region/document changed');
    activeController.current = null;
    setIsRunning(false);
    setFailure(null);
    setImageReceipt(undefined);
    setOriginalCropUrl(undefined);
    const active = latestRegionRef.current;
    if (!active) {
      setOutputMode('richTextBox');
      setRegionResult(null);
      setMessage(null);
      setInputDiagnostics([]);
      setLatexDraft('');
      setEquationSvgHtml('');
      return;
    }

    setOutputMode(inferWriterOutputModeFromRegion(active));
    setRegionResult(null);
    setMessage(null);
    setInputDiagnostics([]);
    setLatexDraft(active.reviewedLatex ?? '');
    return () => {
      runGeneration.current += 1;
      activeController.current?.abort('OCR region action panel unmounted');
      activeController.current = null;
    };
  }, [region?.id, region?.exportMark, region?.imageCleanup, store.documentFingerprint,
    store.engineId, store.profileId, processingPolicy, sessionDocumentKey, sessionRevisionId]);

  const activeRegionId = region?.id;
  const activeRegionExportMark = region?.exportMark;

  React.useEffect(() => {
    if (!activeRegionId || activeRegionExportMark !== 'equation') {
      setEquationSvgHtml('');
      return;
    }
    const sourceLatex = latexDraft.trim();
    if (!sourceLatex) {
      setEquationSvgHtml('');
      return;
    }
    let cancelled = false;
    void renderToSvg(sourceLatex)
      .then((svg) => {
        if (!cancelled) setEquationSvgHtml(svg);
      })
      .catch(() => {
        if (!cancelled) setEquationSvgHtml('');
      });
    return () => {
      cancelled = true;
    };
  }, [activeRegionExportMark, activeRegionId, latexDraft]);

  if (!region) {
    return (
      <div
        className="rounded border border-slate-200 bg-white p-3 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400"
        data-testid="ocr-region-action-empty"
      >
        Select an OCR region to run region OCR.
      </div>
    );
  }

  // Old project files can contain identical bbox values with opposite
  // origins. Without capture provenance there is no safe automatic Y-flip.
  const requiresGeometryReview = region.geometryProvenance !== 'pdf-user-space-v2';
  const canRun = Boolean((pageInput || resolvePageInput) && !isRunning && !requiresGeometryReview);
  const canConvert = Boolean(regionResult?.text || regionResult?.blocks.some((block) => block.type === 'table'));
  const isEquation = region.exportMark === 'equation';
  const recognizerId = regionResult?.recognitionEngineId ?? store.engineId;
  const recognizerLabel = defaultOcrEngineRegistry.getEngine(recognizerId)?.label ?? recognizerId;
  const plan = processingPolicy ? planOcrArea(region, processingPolicy, store.profileId) : undefined;
  const pageResult = isEquation && store.correctedResult?.documentFingerprint === region.documentFingerprint
    && store.correctedResult.coverage?.revisionId === sessionRevisionId
    ? store.correctedResult.pages.find(page => region.pageId && page.pageId
      ? page.pageId === region.pageId
      : page.pageIndex === region.pageIndex)
    : undefined;
  const pageFragments = pageResult?.geometryProvenance === 'pdf-user-space-v2'
    ? scopedOcrWords(pageResult, region.bbox).words?.map(word => word.text).join(' ').trim()
    : undefined;

  const runSelectedRegion = async () => {
    if (activeController.current || requiresGeometryReview) return;
    const controller = new AbortController();
    activeController.current = controller;
    const generation = ++runGeneration.current;
    const startedSession = useSessionStore.getState();
    const startedRevision = startedSession.activeRevisionId;
    const startedPageId = startedSession.pageGraph?.pages[region.pageIndex]?.pageId;
    const isCurrentOwner = () => {
      const session = useSessionStore.getState();
      const ocr = useOcrStore.getState();
      const currentRegion = ocr.regions.find((item) => item.id === region.id);
      return !controller.signal.aborted
        && runGeneration.current === generation
        && session.documentKey === startedSession.documentKey
        && session.activeRevisionId === startedRevision
        && session.pageGraph?.pages[region.pageIndex]?.pageId === startedPageId
        && (!region.pageId || region.pageId === startedPageId)
        && ocr.documentFingerprint === region.documentFingerprint
        && currentRegion?.documentFingerprint === region.documentFingerprint
        && currentRegion.pageIndex === region.pageIndex
        && currentRegion.pageId === region.pageId
        && currentRegion.geometryProvenance === region.geometryProvenance
        && currentRegion.imageCleanup === region.imageCleanup
        && currentRegion.exportMark === region.exportMark
        && currentRegion.mode === region.mode
        && currentRegion.bbox.x === region.bbox.x
        && currentRegion.bbox.y === region.bbox.y
        && currentRegion.bbox.width === region.bbox.width
        && currentRegion.bbox.height === region.bbox.height;
    };
    setIsRunning(true);
    setFailure(null);
    setMessage(null);
    setInputDiagnostics([]);
    setRegionResult(null);
    setImageReceipt(undefined);

    try {
      const resolved = resolvePageInput
        ? await resolvePageInput(region, controller.signal, plan?.raster)
        : pageInput
          ? { pageInput, diagnostics: [], rasterized: false, originalCrop: undefined }
          : null;

      if (!isCurrentOwner()) return;
      if (!resolved) {
        setFailure('No page input is available for this OCR region.');
        return;
      }

      setInputDiagnostics(resolved.diagnostics ?? []);
      if (resolved.originalCrop?.length) {
        setOriginalCropUrl(URL.createObjectURL(new Blob([resolved.originalCrop.slice().buffer], { type: 'image/png' })));
      }
      if (plan && resolved.rasterized && resolved.pageInput.imageBytes.length) {
        const cleanup = OCR_AREA_CLEANUP_LABELS[plan.raster.preprocessing.mode ?? 'none'];
        const { rasterWidth, rasterHeight } = resolved.pageInput;
        setImageReceipt(rasterWidth && rasterHeight ? `${cleanup} · ${rasterWidth} × ${rasterHeight} px` : cleanup);
      }
      const result = await runOcrRegion({
        documentFingerprint: region.documentFingerprint,
        region,
        page: resolved.pageInput,
        engineId: store.engineId,
        profileId: plan?.profileId ?? store.profileId,
        recognition: plan?.recognition,
        signal: controller.signal,
      });

      // An old asynchronous result must not publish to a new page/document,
      // even if the region index or text happens to match.
      if (!isCurrentOwner()) return;
      setRegionResult(result.regionResult);
      onRegionResult?.(result.regionResult);

      if (isEquation) {
        setMessage(result.regionResult.text
          ? 'Text fragments detected. Check the fractions, subscripts, and exponents against the scan.'
          : 'No characters were detected in this crop. Enter LaTeX from the source image.');
      } else {
        setMessage(
          result.pageResult.status === 'partial'
            ? 'Region OCR returned partial results. Review them before use.'
            : result.regionResult.text || result.regionResult.blocks.some((block) => block.type === 'table')
              ? 'Region OCR completed.'
              : 'Region OCR completed, but no text/table block was found inside this region.',
        );
      }
    } catch (error) {
      if (isCurrentOwner()) {
        setFailure(error instanceof Error ? error.message : 'Recognition did not finish.');
      }
    } finally {
      if (activeController.current === controller) {
        activeController.current = null;
        setIsRunning(false);
      }
    }
  };

  const convertToWriter = () => {
    if (!regionResult) {
      return;
    }

    const converted = ocrRegionResultToWriterElement(regionResult, {
      outputMode,
      useFirstRowAsHeader: true,
    });

    if (!converted.element) {
      setMessage(converted.diagnostics[0]?.message ?? 'Region could not be converted to Writer element.');
      return;
    }

    onWriterElementCreated?.(converted.element);
    setMessage(`Created Writer element: ${converted.element.type}.`);
  };

  return (
    <div
      className="rounded border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-950"
      data-testid="ocr-region-action-panel"
    >
      <div className="mb-2 flex items-center gap-2">
        <FileText className="h-4 w-4 text-blue-600" />
        <div>
          <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
            Read selected area
          </h4>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Review the recognized text before sending it to Writer.
          </p>
        </div>
      </div>

      <div className="mb-2 rounded bg-slate-50 px-2 py-2 text-xs text-slate-600 dark:bg-slate-900 dark:text-slate-300">
        <div>
          Content: <span className="font-medium capitalize">{isEquation ? 'Equation' : region.mode}</span>
        </div>
        <div>
          Page {region.pageIndex + 1} · selected directly on the document
        </div>
      </div>

      {requiresGeometryReview ? (
        <div
          role="status"
          className="mb-2 rounded border border-amber-300 bg-amber-50 px-2 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
          data-testid="ocr-region-geometry-review"
        >
          Review Required: this region was saved without a verified PDF coordinate
          origin. Reselect the area on the source page using OCR Area before
          running recognition. The stored region and corrections are preserved.
        </div>
      ) : null}

      {inputDiagnostics.length > 0 ? (
        <div
          className="mb-2 rounded bg-slate-50 px-2 py-1 text-[11px] text-slate-600 dark:bg-slate-900 dark:text-slate-300"
          data-testid="ocr-region-input-diagnostics"
        >
          {inputDiagnostics.map((diagnostic, index) => (
            <div key={`${diagnostic.code}-${index}`}>
              {diagnostic.code}: {diagnostic.message}
            </div>
          ))}
        </div>
      ) : null}

      <label className="mb-2 block text-xs text-slate-600 dark:text-slate-300">
        Save a crop or equation
        <select
          className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
          value={region.exportMark ?? ''}
          disabled={isRunning}
          data-testid="ocr-region-export-mark"
          onChange={(event) => {
            const rawValue = event.currentTarget.value;
            const nextMark = (rawValue || undefined) as OcrRegionExportMark | undefined;
            const updated = updateOcrRegionExportMark(region, nextMark);
            const draft = nextMark === 'equation' && !updated.reviewedLatex
              ? findOcrEquationDraftForRegion(updated, useOcrStore.getState().result) : undefined;
            persistRegion(draft ? updateOcrRegionLatexDraft(updated, draft) : updated);
            if (nextMark !== 'equation') {
              setEquationSvgHtml('');
            }
          }}
        >
          <option value="">Recognized text only</option>
          <option value="equation">Equation (review LaTeX)</option>
          <option value="figure">Figure crop</option>
          <option value="complex-table">Complex table crop</option>
        </select>
      </label>

      {plan && canPrepareImage && (
        <div className="mb-2 rounded border border-slate-200 p-2 text-xs dark:border-slate-800">
          <label className="block font-medium">
            Image cleanup for this area
            <select
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
              value={region.imageCleanup ?? ''}
              disabled={isRunning || requiresGeometryReview}
              onChange={event => {
                const value = event.currentTarget.value;
                persistRegion(updateOcrRegionImageCleanup(region, isOcrRegionImageCleanup(value) ? value : undefined));
              }}
            >
              <option value="">Automatic</option>
              {Object.entries(OCR_AREA_CLEANUP_CHOICES).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <p className="mt-1 text-slate-600 dark:text-slate-400">
            {OCR_AREA_CLEANUP_LABELS[plan.raster.preprocessing.mode ?? 'none']} · {Number(plan.raster.scale.toFixed(2))}× requested
            <span className="block">Text recognizer: {recognizerLabel}</span>
            {plan.recognition.domainLexicon === 'engineering' && <span className="block">Text corrections: Engineering and units</span>}
            {plan.recognition.domainLexicon === 'none' && <span className="block">Text corrections: Raw OCR tokens</span>}
          </p>
          {imageReceipt && <p className="mt-1 text-slate-600 dark:text-slate-400" data-testid="ocr-area-input-receipt">
            Rendered: {imageReceipt}
          </p>}
        </div>
      )}

      {isEquation ? (
        <div
          className="mb-2 space-y-2 rounded border border-indigo-200 bg-indigo-50/40 p-2 dark:border-indigo-900 dark:bg-indigo-950/20"
          data-testid="ocr-region-equation-review"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-indigo-900 dark:text-indigo-100">
              Equation LaTeX Review
            </span>
            <span
              className={[
                'rounded px-1.5 py-0.5 text-[10px] font-medium',
                isOcrRegionResolvedEquation(region)
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200',
              ].join(' ')}
              data-testid="ocr-region-equation-status"
            >
              {isOcrRegionResolvedEquation(region)
                ? 'Confirmed LaTeX'
                : 'Unresolved (exports crop)'}
            </span>
          </div>

          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            Automatic image-to-LaTeX is unavailable. Text OCR can suggest characters for a draft.
          </p>
          {pageFragments && (
            <div className="space-y-1 rounded bg-white p-2 text-[11px] dark:bg-slate-900">
              <div className="font-medium">Text fragments from page OCR</div>
              <p className="break-words">{pageFragments}</p>
            </div>
          )}
          {originalCropUrl && (
            <figure className="space-y-1">
              <figcaption className="text-[11px] font-medium">Original equation crop</figcaption>
              <img className="max-h-52 w-full object-contain" src={originalCropUrl} alt="Selected equation before OCR cleanup" />
            </figure>
          )}
          <EquationEditor
            initialValue={region.reviewedLatex ?? ''}
            value={latexDraft}
            ariaLabel="Equation LaTeX"
            placeholder="Enter verified LaTeX (e.g. F = G m_1 m_2 / r^2)"
            testId="ocr-region-equation-editor"
            onChange={(nextLatex) => {
              setLatexDraft(nextLatex);
              if (region.latexConfirmed || nextLatex !== (region.reviewedLatex ?? '')) {
                persistRegion(updateOcrRegionLatexDraft(region, nextLatex));
              }
            }}
          />

          <div
            className="flex min-h-[44px] items-center justify-center overflow-x-auto rounded border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-slate-950"
            data-testid="ocr-region-equation-svg"
          >
            {equationSvgHtml ? (
              <div dangerouslySetInnerHTML={{ __html: equationSvgHtml }} />
            ) : (
              <span className="text-[11px] text-slate-400">
                Enter LaTeX to preview math SVG.
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={!latexDraft.trim()}
              onClick={() => {
                const confirmed = confirmOcrRegionLatex(region, latexDraft);
                persistRegion(confirmed);
                setLatexDraft(confirmed.reviewedLatex ?? '');
                setMessage('Equation LaTeX saved and confirmed.');
              }}
              data-testid="ocr-region-save-confirm-latex"
            >
              Save and confirm
            </Button>

            {regionResult?.text ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  const seed = regionResult.text.trim();
                  setLatexDraft(seed);
                  persistRegion(updateOcrRegionLatexDraft(region, seed));
                }}
                data-testid="ocr-region-use-ocr-latex"
              >
                Use area text as draft
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <label className="block text-xs text-slate-600 dark:text-slate-300">
        {isEquation ? 'Writer output for text fragments' : 'Writer output'}
        <select
          className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
          value={outputMode}
          data-testid="ocr-region-output-mode"
          onChange={(event) =>
            setOutputMode(event.currentTarget.value as OcrRegionToWriterOptions['outputMode'])
          }
        >
          <option value="richTextBox">Text box</option>
          <option value="richNote">Note</option>
          <option value="reviewLabel">Review label</option>
          <option value="tableBox">Table</option>
        </select>
      </label>

      {regionResult ? (
        <div
          className="mt-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs dark:border-slate-800 dark:bg-slate-900"
          data-testid="ocr-region-result-preview"
        >
          <div className="mb-1 font-medium text-slate-800 dark:text-slate-100">
            {isEquation ? 'Area text fragments' : 'Result preview'}
          </div>
          <pre className="max-h-28 overflow-auto whitespace-pre-wrap text-[11px] text-slate-600 dark:text-slate-300">
            {regionResult.text || '(No text found)'}
          </pre>
          {!isEquation && <div className="mt-1 text-[11px] text-slate-500">
            Blocks: {regionResult.blocks.length} · Confidence: {Math.round(regionResult.confidence * 100)}%
          </div>}
        </div>
      ) : null}

      {failure ? (
        <div
          role="alert"
          className="mt-2 rounded border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200"
          data-testid="ocr-region-action-error"
        >
          <strong>Region OCR failed.</strong> {failure} Retry OCR after resolving the issue.
        </div>
      ) : null}

      {message ? (
        <p
          className="mt-2 rounded bg-slate-50 px-2 py-1 text-xs text-slate-600 dark:bg-slate-900 dark:text-slate-300"
          role="status"
          data-testid="ocr-region-action-message"
        >
          {message}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          onClick={runSelectedRegion}
          disabled={!canRun}
          data-testid="ocr-region-run"
        >
          <Play className="mr-1 h-3.5 w-3.5" />
          {isRunning ? 'Running' : isEquation ? 'Read visible characters' : 'Run region OCR'}
        </Button>
        {isRunning ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => {
              runGeneration.current += 1;
              activeController.current?.abort('OCR region canceled by user');
              activeController.current = null;
              setIsRunning(false);
              setMessage('Region OCR canceled.');
            }}
            data-testid="ocr-region-cancel"
          >
            Cancel OCR
          </Button>
        ) : null}

        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={convertToWriter}
          disabled={!canConvert}
          data-testid="ocr-region-convert"
        >
          <Send className="mr-1 h-3.5 w-3.5" />
          Create Writer element
        </Button>
      </div>
    </div>
  );
};
