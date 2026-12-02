/* eslint-disable react-hooks/set-state-in-effect */
import React from 'react';
import {
  FileText,
  Play,
  Send,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import type { StructureKind, StructuredDraft } from '@/core/ocr/structured/ocrStructuredDraft';
import { OcrNumericQueue } from './OcrNumericQueue';
import { addNumericQueueEntry, matchesRegionSource, numericSourceAnchor, recordNumericQueueDecision, type NumericQueueEntry } from '@/core/ocr/numeric/numericReviewQueue';
import { OcrNumericReviewPreview, type NumericCapture } from './OcrNumericReviewPreview';
import { OcrStructuredDraftPreview } from './OcrStructuredDraftPreview';
import type { OcrDiagnostic } from '@/core/ocr/types';
import type { OcrEnginePageInput } from '@/core/ocr/engines/ocrEngineContract';
import type { OcrRegion, OcrRegionExportMark, OcrRegionResult } from '@/core/ocr/ocrRegionModel';
import {
  confirmOcrRegionLatex,
  findOcrEquationDraftForRegion,
  isOcrRegionResolvedEquation,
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

  /**
   * Synchronous fallback input. Used when no async resolver is supplied.
   */
  pageInput: OcrEnginePageInput | null;

  /**
   * Async page-input resolver. Used for real PDF region rasterization.
   */
  resolvePageInput?: (region: OcrRegion, signal?: AbortSignal, structure?: StructureKind | 'number') => Promise<{
    pageInput: OcrEnginePageInput;
    diagnostics?: OcrDiagnostic[];
    source?: 'pdf-raster' | 'fallback';
  }>;

  enableNumericReview?: boolean;
  onRegionResult?: (result: OcrRegionResult) => void;
  onUpdateRegion?: (region: OcrRegion) => void;
  onWriterElementCreated?: (element: WriterElementV2) => void;
}

export const OcrRegionActionPanel: React.FC<OcrRegionActionPanelProps> = ({
  region,
  pageInput,
  resolvePageInput,
  enableNumericReview = import.meta.env.VITE_OCR_NUMERIC_PROTOTYPE === '1',
  onRegionResult,
  onUpdateRegion,
  onWriterElementCreated,
}) => {
  const store = useOcrStore(useShallow((state) => ({
    engineId: state.engineId,
    profileId: state.profileId,
    documentFingerprint: state.documentFingerprint,
    upsertOcrRegion: state.upsertOcrRegion,
  })));
  const sessionDocumentKey = useSessionStore((state) => state.documentKey);
  const sessionRevision = useSessionStore((state) => state.activeRevisionId);
  const sessionPageGraph = useSessionStore((state) => state.pageGraph);
  const savedRegions = useOcrStore((state) => state.regions);
  const queueScope = JSON.stringify([store.documentFingerprint, sessionDocumentKey, sessionRevision]);
  const [queue, setQueue] = React.useState<{ scope: string; entries: readonly NumericQueueEntry[] }>({
    scope: queueScope, entries: [],
  });
  const liveEntries = queue.scope === queueScope ? queue.entries.filter((entry) => {
    const saved = savedRegions.find((item) => item.id === entry.anchor.regionId);
    return Boolean(saved && matchesRegionSource(entry, saved, sessionPageGraph?.pages[saved.pageIndex]?.pageId));
  }) : [];
  React.useEffect(() => {
    // Permanently discard removed/re-anchored entries, including their private pixels.
    setQueue((previous) => {
      if (previous.scope !== queueScope) return { scope: queueScope, entries: [] };
      const entries = previous.entries.filter((entry) => {
        const saved = savedRegions.find((item) => item.id === entry.anchor.regionId);
        return Boolean(saved && matchesRegionSource(entry, saved, sessionPageGraph?.pages[saved.pageIndex]?.pageId));
      });
      return entries.length === previous.entries.length ? previous : { scope: queueScope, entries };
    });
  }, [queueScope, savedRegions, sessionPageGraph]);
  const stillOwned = (entry: NumericQueueEntry) => {
    const session = useSessionStore.getState();
    const ocr = useOcrStore.getState();
    const saved = ocr.regions.find((item) => item.id === entry.anchor.regionId);
    const pageId = saved && session.pageGraph?.pages[saved.pageIndex]?.pageId;
    return JSON.stringify([ocr.documentFingerprint, session.documentKey, session.activeRevisionId]) === queueScope &&
      Boolean(saved && matchesRegionSource(entry, saved, pageId));
  };
  const numericQueue = enableNumericReview ? (
    <OcrNumericQueue key={queueScope} entries={liveEntries}
      onDecide={(entry, source, value) => {
        if (!stillOwned(entry)) return false;
        setQueue((previous) => previous.scope === queueScope ? {
          scope: queueScope, entries: recordNumericQueueDecision(previous.entries, entry.anchor.key, source, value),
        } : previous);
        return true;
      }}
      onRemove={(entry) => {
        if (!stillOwned(entry)) return;
        setQueue((previous) => previous.scope === queueScope ? {
          scope: queueScope, entries: previous.entries.filter((item) => item.anchor.key !== entry.anchor.key),
        } : previous);
      }} />
  ) : null;
  const runGeneration = React.useRef(0);
  const activeController = React.useRef<AbortController | null>(null);
  const latestRegionRef = React.useRef(region);
  React.useEffect(() => {
    latestRegionRef.current = region;
  }, [region]);

  const [structureKind, setStructureKind] = React.useState<StructureKind | 'number' | ''>('');
  const [structureCapture, setStructureCapture] = React.useState<{ draft: StructuredDraft; bytes: Uint8Array } | null>(null);
  const [numericCapture, setNumericCapture] = React.useState<(NumericCapture & { anchor?: NumericQueueEntry['anchor'] }) | null>(null);
  const [isRunning, setIsRunning] = React.useState(false);
  const [regionResult, setRegionResult] = React.useState<OcrRegionResult | null>(null);
  const [failure, setFailure] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const [inputDiagnostics, setInputDiagnostics] = React.useState<OcrDiagnostic[]>([]);
  const [outputMode, setOutputMode] = React.useState<OcrRegionToWriterOptions['outputMode']>('richTextBox');
  const [latexDraft, setLatexDraft] = React.useState<string>('');
  const [equationSvgHtml, setEquationSvgHtml] = React.useState<string>('');
  const [equationCapture, setEquationCapture] = React.useState<{ bytes: Uint8Array; suggestion?: string } | null>(null);
  const [equationSourceUrl, setEquationSourceUrl] = React.useState<string>();
  React.useEffect(() => {
    if (!equationCapture || typeof URL.createObjectURL !== 'function') {
      setEquationSourceUrl(undefined);
      return;
    }
    const url = URL.createObjectURL(new Blob([Uint8Array.from(equationCapture.bytes)], { type: 'image/png' }));
    setEquationSourceUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [equationCapture]);

  const persistRegion = React.useCallback((nextRegion: OcrRegion) => {
    if (onUpdateRegion) {
      onUpdateRegion(nextRegion);
    } else {
      store.upsertOcrRegion(nextRegion);
    }
  }, [onUpdateRegion, store]);

  React.useEffect(() => {
    // Invalidate pending raster/recognition only when selected region ID or document changes.
    runGeneration.current += 1;
    activeController.current?.abort('OCR region/document changed');
    activeController.current = null;
    setIsRunning(false);
    setFailure(null);
    setEquationCapture(null);
    setStructureCapture(null);
    setNumericCapture(null);
    setStructureKind('');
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
  }, [region?.id, region?.exportMark, region?.pageId, region?.pageIndex, region?.bbox.x, region?.bbox.y, region?.bbox.width, region?.bbox.height,
    store.documentFingerprint, sessionDocumentKey, sessionRevision]);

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
      <>
        {numericQueue}
        <div
          className="rounded border border-slate-200 bg-white p-3 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400"
          data-testid="ocr-region-action-empty"
        >
          Select an OCR region to run region OCR.
        </div>
      </>
    );
  }

  // Old project files can contain identical bbox values with opposite
  // origins. Without capture provenance there is no safe automatic Y-flip.
  const requiresGeometryReview = region.geometryProvenance !== 'pdf-user-space-v2';
  const canRun = Boolean((pageInput || resolvePageInput) && !isRunning && !requiresGeometryReview);
  const canConvert = Boolean(regionResult?.text || regionResult?.blocks.some((block) => block.type === 'table'));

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
        && currentRegion.exportMark === region.exportMark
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
    setEquationCapture(null);
    setStructureCapture(null);
    setNumericCapture(null);

    try {
      const resolved = resolvePageInput
        ? await resolvePageInput(region, controller.signal, structureKind || undefined)
        : pageInput
          ? { pageInput, diagnostics: [] }
          : null;

      if (!isCurrentOwner()) return;
      if (!resolved) {
        setFailure('No page input is available for this OCR region.');
        return;
      }

      setInputDiagnostics(resolved.diagnostics ?? []);
      if (structureKind === 'number' && region.exportMark !== 'equation') {
        if (!enableNumericReview || !('source' in resolved) || resolved.source !== 'pdf-raster') {
          setFailure('Check number requires the original PDF crop.');
          return;
        }
        const bytes = resolved.pageInput.imageBytes;
        setNumericCapture({ bytes });
        const { readNumericCrop } = await import('@/core/ocr/numeric/numericReadClient');
        if (!isCurrentOwner()) return;
        const review = await readNumericCrop(bytes, controller.signal);
        if (isCurrentOwner()) setNumericCapture({ bytes, review,
          ...(startedPageId ? { anchor: numericSourceAnchor(region, startedPageId) } : {}) });
        return;
      }
      if (structureKind && structureKind !== 'number' && region.exportMark !== 'equation') {
        if (!('source' in resolved) || resolved.source !== 'pdf-raster') {
          setFailure('The selected PDF could not be used to render this crop.');
          return;
        }
        const bytes = resolved.pageInput.imageBytes;
        const { readOcrStructuredDraft } = await import('@/core/ocr/structured/ocrStructuredDraftClient');
        const draft = await readOcrStructuredDraft(bytes, structureKind, controller.signal);
        if (!isCurrentOwner()) return;
        if (draft) setStructureCapture({ draft, bytes });
        else setMessage(structureKind === 'table'
          ? 'Could not verify a complete ruled grid. Select one table with all outer edges. Merged or missing rules are not inferred.'
          : 'Could not verify a sequence of at least three numbered questions. Select complete questions, including the left numbers and all four choices.');
        return;
      }
      if (region.exportMark === 'equation') {
        if (!resolved.pageInput.imageBytes.byteLength) {
          setFailure('No image was available for this equation selection.');
          return;
        }
        const bytes = resolved.pageInput.imageBytes;
        setEquationCapture({ bytes });
        const { recognizeOcrFormulaCrop } = await import('@/core/ocr/layout/recognizeOcrFormulaCrop');
        const suggestion = await recognizeOcrFormulaCrop(bytes, controller.signal);
        if (!isCurrentOwner()) return;
        setEquationCapture({ bytes, suggestion });
        setMessage(suggestion
          ? 'Formula draft ready. Compare it with the source crop before confirming.'
          : 'Could not read the formula reliably. Tighten the selection or enter LaTeX from the source crop.');
        return;
      }
      const result = await runOcrRegion({
        documentFingerprint: region.documentFingerprint,
        region,
        page: resolved.pageInput,
        engineId: store.engineId,
        profileId: store.profileId,
        signal: controller.signal,
      });

      // An old asynchronous result must not publish to a new page/document,
      // even if the region index or text happens to match.
      if (!isCurrentOwner()) return;
      setRegionResult(result.regionResult);
      onRegionResult?.(result.regionResult);

      setMessage(
        result.pageResult.status === 'partial'
          ? 'Region OCR returned partial results. Review them before use.'
          : result.regionResult.text || result.regionResult.blocks.some((block) => block.type === 'table')
            ? 'Region OCR completed.'
            : 'Region OCR completed, but no text/table block was found inside this region.',
      );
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
            Region OCR Action
          </h4>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Run OCR on selected region and convert to Writer content.
          </p>
        </div>
      </div>

      <div className="mb-2 rounded bg-slate-50 px-2 py-2 text-xs text-slate-600 dark:bg-slate-900 dark:text-slate-300">
        <div>
          Mode: <span className="font-medium">{region.mode}</span>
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
        Export mark
        <select
          className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
          value={region.exportMark ?? ''}
          data-testid="ocr-region-export-mark"
          disabled={isRunning}
          onChange={(event) => {
            const rawValue = event.currentTarget.value;
            const nextMark = (rawValue || undefined) as OcrRegionExportMark | undefined;
            const updated = updateOcrRegionExportMark(region, nextMark);
            const draft = nextMark === 'equation' && !updated.reviewedLatex
              ? findOcrEquationDraftForRegion(updated, useOcrStore.getState().result) : undefined;
            persistRegion(draft ? updateOcrRegionLatexDraft(updated, draft) : updated);
            setEquationCapture(null);
            setStructureKind('');
            setStructureCapture(null);
            setNumericCapture(null);
            if (nextMark !== 'equation') {
              setEquationSvgHtml('');
            }
          }}
        >
          <option value="">OCR only (no crop mark)</option>
          <option value="equation">Equation</option>
          <option value="figure">Figure</option>
          <option value="complex-table">Complex table</option>
        </select>
      </label>

      {region.exportMark !== 'equation' && resolvePageInput ? (
        <label className="mb-2 block text-xs text-slate-600 dark:text-slate-300">
          Read region as
          <select className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:bg-slate-900"
            data-testid="ocr-structure-kind" value={structureKind} disabled={isRunning}
            onChange={(event) => {
              setStructureKind(event.currentTarget.value as StructureKind | 'number' | '');
              setStructureCapture(null); setNumericCapture(null); setRegionResult(null); setMessage(null); setFailure(null);
            }}>
            <option value="">Plain OCR</option>
            {enableNumericReview ? <option value="number">Check number (experimental)</option> : null}
            <option value="table">Ruled table draft (experimental)</option>
            <option value="questions">Numbered questions with (a)–(d) (experimental)</option>
          </select>
        </label>
      ) : null}
      {structureKind === 'number' && !numericCapture ? (
        <p className="mb-2 text-xs text-slate-600 dark:text-slate-300">
          Select one short number with its unit. Runs on this device. First use loads bundled OCR assets.
        </p>
      ) : null}
      {numericQueue}
      {numericCapture ? <OcrNumericReviewPreview capture={numericCapture} /> : null}
      {numericCapture?.review && numericCapture.anchor?.regionId === region.id && !isRunning ? (
        <Button type="button" size="sm" variant="secondary"
          disabled={liveEntries.some((entry) => entry.anchor.key === numericCapture.anchor?.key)}
          onClick={() => {
            const { anchor, bytes, review } = numericCapture;
            if (!anchor || !review) return;
            const entry = { anchor, bytes, review };
            if (!stillOwned(entry)) return;
            const entries = addNumericQueueEntry(liveEntries, entry);
            if (entries === liveEntries) {
              setMessage('Numeric review queue is full. Remove an entry before adding another.');
              return;
            }
            setQueue({ scope: queueScope, entries });
            setMessage('Added to the numeric review queue. Nothing was applied to the document.');
          }}>
          {liveEntries.some((entry) => entry.anchor.key === numericCapture.anchor?.key) ? 'Already queued' : 'Add to numeric review queue'}
        </Button>
      ) : null}
      {structureCapture ? <OcrStructuredDraftPreview draft={structureCapture.draft}
        bytes={structureCapture.bytes} region={region} /> : null}

      {region.exportMark === 'equation' ? (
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

          {equationSourceUrl && equationCapture ? (
            <figure className="mb-1 rounded border bg-white p-2 text-xs text-slate-700">
              <figcaption>Original equation crop</figcaption>
              <img src={equationSourceUrl} alt="Original selected equation"
                className="mx-auto max-h-36 max-w-full object-contain" />
            </figure>
          ) : null}
          {equationCapture?.suggestion ? (
            <div className="space-y-1">
              <code className="block break-all text-xs" data-testid="ocr-formula-suggestion">{equationCapture.suggestion}</code>
              <Button type="button" size="sm" onClick={() => {
                const next = equationCapture.suggestion!;
                setLatexDraft(next);
                persistRegion(updateOcrRegionLatexDraft(region, next));
              }} disabled={isRunning} data-testid="ocr-formula-use-draft">
                Use suggested draft
              </Button>
            </div>
          ) : null}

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
                Use OCR text
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <label className="block text-xs text-slate-600 dark:text-slate-300">
        Writer output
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
            Result preview
          </div>
          <pre className="max-h-28 overflow-auto whitespace-pre-wrap text-[11px] text-slate-600 dark:text-slate-300">
            {regionResult.text || '(No text found)'}
          </pre>
          <div className="mt-1 text-[11px] text-slate-500">
            Blocks: {regionResult.blocks.length} · Confidence: {Math.round(regionResult.confidence * 100)}%
          </div>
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
          {isRunning ? 'Running' : region.exportMark === 'equation' ? 'Draft equation from crop' : structureKind === 'number' ? 'Check number' : structureKind ? 'Read structure draft' : 'Run region OCR'}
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
              setNumericCapture(null);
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
