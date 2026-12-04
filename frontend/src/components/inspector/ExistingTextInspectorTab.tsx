import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Loader2,
  ShieldCheck,
  Trash2,
  Type,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';

import type { ExistingTextUiCapability } from '@/adapters/pdf-text/PdfLibExistingTextUiEvaluation';
import { checkExistingTextCapability } from '@/adapters/pdf-text/existingTextAnalysisClient';
import {
  PdfRendererAdapter,
  type PdfDocumentLease,
} from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { ExistingTextRegionReflowPanel } from './ExistingTextRegionReflowPanel';
import { FREE_TEXT_FONTS, NATIVE_REPLACEMENT_FONTS, freeTextFace } from '@/core/annotations/freeTextTypography';
import { Button } from '@/components/ui/Button';
import {
  commandBus,
} from '@/core/commands/bus';
import {
  materializePdfCommand,
} from '@/core/commands/types';
import {
  isOperationCancelledError,
} from '@/core/cancellation/operationCancellation';
import {
  buildExistingTextPageInspection,
  createExistingTextDeleteIntent,
} from '@/core/existing-text/model';
import type {
  ExistingTextSpan,
} from '@/core/existing-text/types';
import { useEditorStore } from '@/core/editor/store';
import { useSessionStore } from '@/core/session/store';
import { useToastStore } from '@/core/toast/store';

type InspectionState =
  | {
      status: 'idle';
      spans: ExistingTextSpan[];
    }
  | {
      status: 'loading';
      spans: ExistingTextSpan[];
    }
  | {
      status: 'ready';
      spans: ExistingTextSpan[];
    }
  | {
      status: 'error';
      spans: ExistingTextSpan[];
      message: string;
    };

export const ExistingTextInspectorTab: React.FC = () => {
  const {
    workingBytes,
    documentKey,
    pageGraph,
    viewState,
  } = useSessionStore(
    useShallow((state) => ({
      workingBytes:
        state.workingBytes,
      documentKey:
        state.documentKey,
      pageGraph:
        state.pageGraph,
      viewState:
        state.viewState,
    })),
  );
  const addToast =
    useToastStore(
      (state) =>
        state.addToast,
    );
  const {
    existingTextSelection,
    setExistingTextSelection,
  } = useEditorStore(
    useShallow((state) => ({
      existingTextSelection:
        state.existingTextSelection,
      setExistingTextSelection:
        state.setExistingTextSelection,
    })),
  );

  const [inspection, setInspection] =
    React.useState<InspectionState>({
      status: 'idle',
      spans: [],
    });
  const [
    selectedSpanId,
    setSelectedSpanId,
  ] = React.useState<string | null>(
    null,
  );
  const [
    replacementText,
    setReplacementText,
  ] = React.useState('');
  const [replacementFont, setReplacementFont] = React.useState<(typeof NATIVE_REPLACEMENT_FONTS)[number]>();
  const [
    capability,
    setCapability,
  ] =
    React.useState<ExistingTextUiCapability | null>(
      null,
    );
  const [
    checking,
    setChecking,
  ] = React.useState(false);
  const [
    replacing,
    setReplacing,
  ] = React.useState(false);
  const activeCheck = React.useRef<AbortController | null>(null);
  const clearCheck = React.useCallback(() => {
    activeCheck.current?.abort();
    activeCheck.current = null;
    setChecking(false);
    setCapability(null);
  }, []);

  const pageIndex =
    viewState.currentPage - 1;
  const pageNode =
    pageGraph?.pages[
      pageIndex
    ] ?? null;

  React.useEffect(() => {
    const controller =
      new AbortController();
    let lease:
      PdfDocumentLease | null =
      null;

    const release =
      async () => {
        if (!lease) return;
        const current = lease;
        lease = null;
        await current.release();
      };

    const inspect = async () => {
      clearCheck();

      if (
        !workingBytes
        || !documentKey
        || !pageNode
      ) {
        setInspection({
          status: 'idle',
          spans: [],
        });
        setSelectedSpanId(
          null,
        );
        return;
      }

      setInspection((current) => ({
        status: 'loading',
        spans: current.spans,
      }));

      try {
        lease =
          await PdfRendererAdapter
            .acquireDocument(
              workingBytes,
            );
        const page =
          await lease.doc.getPage(
            viewState.currentPage,
          );
        try {
          const items =
            await PdfRendererAdapter
              .getPageExistingTextSourceItems(
                page,
                controller.signal,
              );
          const next =
            buildExistingTextPageInspection(
              {
                revisionId:
                  documentKey,
                pageId:
                  pageNode.pageId,
                pageIndex,
              },
              items,
            );
          setInspection({
            status: 'ready',
            spans: next.spans,
          });
          setSelectedSpanId(
            (current) => {
              if (
                current
                && next.spans.some(
                  (span) =>
                    span.id
                    === current,
                )
              ) {
                return current;
              }
              return (
                next.spans.find(
                  (span) =>
                    span.editability
                    === 'native-replacement-candidate',
                )?.id
                ?? next.spans[0]
                  ?.id
                ?? null
              );
            },
          );
        } finally {
          page.cleanup();
        }
      } catch (error) {
        if (
          isOperationCancelledError(
            error,
          )
        ) {
          return;
        }
        setInspection({
          status: 'error',
          spans: [],
          message:
            error instanceof Error
              ? error.message
              : String(error),
        });
        setSelectedSpanId(
          null,
        );
      } finally {
        await release();
      }
    };

    void inspect();

    return () => {
      controller.abort(
        'Existing-text Inspector page changed',
      );
      activeCheck.current?.abort();
      void release();
    };
  }, [
    workingBytes,
    documentKey,
    pageNode,
    pageIndex,
    viewState.currentPage,
    clearCheck,
  ]);

  const directSelectionId = React.useMemo(() => {
    if (
      !existingTextSelection
      || !documentKey
      || !pageNode
      || existingTextSelection.revisionId !== documentKey
      || existingTextSelection.pageId !== pageNode.pageId
    ) {
      return null;
    }
    return inspection.spans.find(
      (span) => span.sourceIndex === existingTextSelection.sourceIndex,
    )?.id ?? null;
  }, [documentKey, existingTextSelection, inspection.spans, pageNode]);

  const [prevDirectSelectionId, setPrevDirectSelectionId] = React.useState<string | null>(directSelectionId);
  if (directSelectionId !== prevDirectSelectionId) {
    setPrevDirectSelectionId(directSelectionId);
    if (directSelectionId && directSelectionId !== selectedSpanId) {
      setSelectedSpanId(directSelectionId);
    }
  }

  const selectedSpan =
    React.useMemo(
      () =>
        inspection.spans.find(
          (span) =>
            span.id
            === selectedSpanId,
        ) ?? null,
      [
        inspection.spans,
        selectedSpanId,
      ],
    );

  const selectedSpanKey = selectedSpan?.id ?? null;
  const selectedSpanText = selectedSpan?.text ?? '';
  React.useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setReplacementText(selectedSpanKey ? selectedSpanText : '');
      setReplacementFont(undefined);
      clearCheck();
    });
    return () => {
      active = false;
      activeCheck.current?.abort();
    };
  }, [selectedSpanKey, selectedSpanText, clearCheck]);

  const checkEdit =
    async () => {
      if (
        !workingBytes
        || !documentKey
        || !selectedSpan
        || selectedSpan.revisionId !== documentKey
      ) {
        return;
      }
      if (
        !replacementFont && replacementText
        === selectedSpan.text
      ) {
        setCapability({
          status: 'unavailable',
          reasons: [
            'Enter replacement text that differs from the current PDF text.',
          ],
        });
        return;
      }

      const controller =
        new AbortController();
      activeCheck.current?.abort();
      activeCheck.current = controller;
      setChecking(true);
      setCapability(null);

      try {
        const next =
          await checkExistingTextCapability({
            pdfBytes:
              workingBytes,
            currentRevisionId:
              documentKey,
            span:
              selectedSpan,
            replacementText,
            styleOverride: replacementFont ? { fontFamily: replacementFont } : undefined,
            signal:
              controller.signal,
          });
        if (!controller.signal.aborted) setCapability(next);
      } catch (error) {
        if (
          controller.signal.aborted || isOperationCancelledError(
            error,
          )
        ) {
          return;
        }
        setCapability({
          status: 'unavailable',
          reasons: [
            error instanceof Error
              ? error.message
              : String(error),
          ],
        });
      } finally {
        if (activeCheck.current === controller) {
          activeCheck.current = null;
          setChecking(false);
        }
      }
    };

  const replaceNative =
    async () => {
      if (
        !workingBytes
        || !documentKey
        || !selectedSpan
        || capability?.status
          !== 'native'
      ) {
        return;
      }

      setReplacing(true);
      try {
        const result =
          await commandBus.execute({
            workingBytes,
            command:
              materializePdfCommand(
                {
                  type:
                    'REPLACE_EXISTING_TEXT',
                  payload: {
                    schemaVersion: 1,
                    span:
                      selectedSpan,
                    intent:
                      capability.intent,
                    provenance:
                      capability.provenance,
                  },
                },
                'toolbar',
                documentKey,
              ),
          });

        if (!result.success) {
          addToast({
            type: 'error',
            title:
              'Text replacement failed',
            message:
              result.error
                ?.message
              ?? result.message,
          });
          return;
        }

        addToast({
          type: 'success',
          title:
            'Existing text replaced',
          message:
            result.message,
        });
        setCapability(null);
      } catch (error) {
        addToast({
          type: 'error',
          title:
            'Text replacement failed',
          message:
            error instanceof Error
              ? error.message
              : String(error),
        });
      } finally {
        setReplacing(false);
      }
    };

  const reconstructFallback =
    async () => {
      if (
        !workingBytes
        || !documentKey
        || !selectedSpan
        || capability?.status
          !== 'fallback-proved'
      ) {
        return;
      }

      setReplacing(true);
      try {
        const result =
          await commandBus.execute({
            workingBytes,
            command:
              materializePdfCommand(
                {
                  type:
                    'RECONSTRUCT_EXISTING_TEXT',
                  payload: {
                    schemaVersion: 1,
                    span:
                      selectedSpan,
                    intent:
                      capability.intent,
                    provenance:
                      capability.provenance,
                  },
                },
                'toolbar',
                documentKey,
              ),
          });

        if (!result.success) {
          addToast({
            type: 'error',
            title:
              'Reconstructed replacement failed',
            message:
              result.error
                ?.message
              ?? result.message,
          });
          return;
        }

        addToast({
          type: 'success',
          title:
            'Reconstructed text applied',
          message:
            result.message,
        });
        setCapability(null);
      } catch (error) {
        addToast({
          type: 'error',
          title:
            'Reconstructed replacement failed',
          message:
            error instanceof Error
              ? error.message
              : String(error),
        });
      } finally {
        setReplacing(false);
      }
    };

  const deleteSpan = async () => {
    if (!workingBytes || !documentKey || !selectedSpan || replacing) return;
    setReplacing(true);
    try {
      const deleteIntent = createExistingTextDeleteIntent(selectedSpan, 'auto');
      const result = await commandBus.execute({
        workingBytes,
        command: materializePdfCommand(
          {
            type: 'DELETE_EXISTING_TEXT',
            payload: {
              schemaVersion: 1,
              span: selectedSpan,
              intent: deleteIntent,
              provenance: capability?.provenance,
              strategy: 'auto',
            },
          },
          'toolbar',
          documentKey,
        ),
      });

      if (!result.success) {
        addToast({
          type: 'error',
          title: 'Deletion failed',
          message: result.error?.message ?? result.message,
        });
        return;
      }

      addToast({
        type: 'success',
        title: 'Existing text deleted',
        message: result.message,
      });
      setExistingTextSelection(null);
    } catch (error) {
      addToast({
        type: 'error',
        title: 'Deletion failed',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setReplacing(false);
    }
  };

  const canInspect =
    Boolean(
      workingBytes
      && documentKey
      && pageNode,
    );

  return (
    <div
      className="p-4 space-y-4"
      data-testid="existing-text-inspector"
    >
      <div className="space-y-1">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
          <FileText className="h-4 w-4" />
          Existing PDF text
        </div>
        <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">
          Inspect page {viewState.currentPage} text and check whether a replacement
          can use the bounded native PDF path.
        </p>
      </div>

      {!canInspect && (
        <StatusCard tone="neutral">
          Existing-text editing needs an active revision, working PDF bytes and
          stable PageId metadata.
        </StatusCard>
      )}

      {canInspect
        && inspection.status
          === 'loading' && (
        <StatusCard tone="neutral">
          <span className="inline-flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Inspecting page text…
          </span>
        </StatusCard>
      )}

      {inspection.status
        === 'error' && (
        <StatusCard tone="danger">
          {inspection.message}
        </StatusCard>
      )}

      {inspection.status
        === 'ready'
        && inspection.spans.length
          === 0 && (
        <StatusCard tone="neutral">
          No inspectable PDF.js text spans were found on this page.
        </StatusCard>
      )}

      {inspection.spans.length > 0 && (
        <>
          <label className="block space-y-1">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Text span
            </span>
            <select
              data-testid="existing-text-span-select"
              className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              value={
                selectedSpanId
                ?? ''
              }
              onChange={(event) => {
                const nextId =
                  event.target.value
                  || null;
                setSelectedSpanId(
                  nextId,
                );

                const nextSpan =
                  inspection.spans.find(
                    (span) =>
                      span.id
                      === nextId,
                  ) ?? null;
                setExistingTextSelection(
                  nextSpan
                    ? {
                        revisionId:
                          nextSpan.revisionId,
                        pageId:
                          nextSpan.pageId,
                        sourceIndex:
                          nextSpan.sourceIndex,
                      }
                    : null,
                );
              }}
            >
              {inspection.spans.map(
                (span) => (
                  <option
                    key={span.id}
                    value={span.id}
                  >
                    {truncate(
                      span.text,
                      46,
                    )}
                    {' — '}
                    {classificationLabel(
                      span,
                    )}
                  </option>
                ),
              )}
            </select>
          </label>

          {selectedSpan && (
            <div className="rounded-md border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-950">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Source
                </span>
                <span
                  className={classificationClass(
                    selectedSpan,
                  )}
                >
                  {classificationLabel(
                    selectedSpan,
                  )}
                </span>
              </div>
              <p className="mt-2 whitespace-pre-wrap break-words text-xs text-slate-800 dark:text-slate-200">
                {selectedSpan.text}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                <span className="inline-flex items-center gap-1 font-mono text-slate-700 dark:text-slate-300">
                  <Type className="h-3 w-3 text-slate-400" />
                  {selectedSpan.fontName || 'Unknown font'}
                </span>
                <span>•</span>
                <span>{selectedSpan.fontSizePt.toFixed(1)} pt</span>
                {capability?.fontMetadata && (
                  <>
                    <span>•</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {capability.fontMetadata.subtype}
                    </span>
                    {capability.fontMetadata.isSubset && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                        Subset
                      </span>
                    )}
                  </>
                )}
                <span>•</span>
                <span>PageId {selectedSpan.pageId}</span>
              </div>
            </div>
          )}

          <label className="block space-y-1">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Replacement
            </span>
            <textarea
              data-testid="existing-text-replacement-input"
              className="min-h-20 w-full resize-y rounded-md border border-slate-300 bg-white px-2 py-2 text-xs text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              value={replacementText}
              onChange={(event) => {
                setReplacementText(
                  event.target.value,
                );
                clearCheck();
              }}
              disabled={
                !selectedSpan
                || selectedSpan
                  .editability
                  === 'unsupported'
                || replacing
              }
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Replacement font</span>
            <select
              className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              value={replacementFont ?? ''}
              disabled={!selectedSpan || selectedSpan.editability === 'unsupported' || replacing}
              onChange={(event) => {
                const family = event.target.value;
                setReplacementFont(NATIVE_REPLACEMENT_FONTS.find((font) => font === family));
                clearCheck();
              }}
            >
              <option value="">Original font</option>
              {NATIVE_REPLACEMENT_FONTS.map((family) => (
                <option key={family} value={family}>{FREE_TEXT_FONTS[freeTextFace(family)].label}</option>
              ))}
            </select>
          </label>

          <Button
            data-testid="existing-text-check-btn"
            variant="secondary"
            size="sm"
            className="w-full"
            disabled={
              !selectedSpan
              || selectedSpan
                .editability
                === 'unsupported'
              || checking
              || replacing
            }
            onClick={() =>
              void checkEdit()
            }
          >
            {checking ? (
              <>
                <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                Checking…
              </>
            ) : (
              'Check edit'
            )}
          </Button>
        </>
      )}

      {capability?.status
        === 'native' && (
        <StatusCard tone="success">
          <div className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-semibold">
                Native replacement available
              </div>
              <div className="mt-1 text-[11px] opacity-90">
                Projected advance {formatPt(capability.nativeFit.projectedReplacementAdvancePt)}
                {' / '}
                observed {formatPt(capability.nativeFit.observedAdvancePt)}.
              </div>
              {capability.nativeFit.layoutAdvisory && (
                <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-300">{capability.nativeFit.layoutAdvisory}</p>
              )}
              {capability.nativeFit.atomicFragmentCount && (
                <p className="mt-1 text-[11px] opacity-90">
                  {capability.nativeFit.atomicFragmentCount} checked fragments will be edited together without moving their slots.
                </p>
              )}
              {capability.nativeFit.bundledDigitFallback && (
                <p className="mt-1 text-[11px] opacity-90">
                  Only the changed digit uses the bundled substitute font (DejaVu Sans).
                </p>
              )}
              {capability.nativeFit.matchingEmbeddedDigit && (
                <p className="mt-1 text-[11px] opacity-90">
                  The changed digit uses a matching font subset already embedded in this PDF.
                </p>
              )}
              {capability.nativeFit.letterSpacingReductionPt !== undefined && (
                <p className="mt-1 text-[11px] opacity-90">
                  Letter spacing is reduced by {formatPt(capability.nativeFit.letterSpacingReductionPt)} to fit the available space.
                </p>
              )}
            </div>
          </div>
          <Button
            data-testid="existing-text-replace-btn"
            size="sm"
            className="mt-3 w-full"
            disabled={replacing}
            onClick={() =>
              void replaceNative()
            }
          >
            {replacing
              ? 'Replacing…'
              : 'Replace existing text'}
          </Button>
        </StatusCard>
      )}

      {capability?.status
        === 'fallback-proved' && (
        <StatusCard tone="warning">
          <div className="flex items-start gap-2">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-semibold">
                {capability.fallbackReason === 'SUBSET_GLYPH_SUBSTITUTION'
                  ? `Subset font fallback (${capability.substituteFontName ?? 'Helvetica'})`
                  : capability.fallbackReason === 'STYLE_OVERRIDE'
                  ? 'Style override reconstruction'
                  : 'Replacement is too wide; fallback evidence is proved'}
              </div>
              <div className="mt-1 text-[11px] opacity-90">
                {capability.fallbackReason === 'SUBSET_GLYPH_SUBSTITUTION'
                  ? `Characters outside the embedded font subset will be rendered cleanly using the closest matching standard font (${capability.substituteFontName ?? 'Helvetica'}) over a proved solid background.`
                  : capability.fallbackReason === 'STYLE_OVERRIDE'
                  ? 'Custom typography and styling overrides will be applied over a proved solid background.'
                  : 'A solid background and foreign-paint-free clearance region were proved for this revision. Applying this action masks the proved source appearance and redraws the replacement; it does not rewrite the original text operator.'}
              </div>
            </div>
          </div>
          <Button
            data-testid="existing-text-reconstruct-btn"
            size="sm"
            className="mt-3 w-full"
            disabled={replacing}
            onClick={() =>
              void reconstructFallback()
            }
          >
            {replacing
              ? 'Applying…'
              : 'Apply reconstructed replacement'}
          </Button>
        </StatusCard>
      )}

      {capability?.status
        === 'unavailable' && (
        <StatusCard tone="danger">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="w-full">
              <div className="font-semibold">
                Editing unavailable
              </div>
              {capability.nativeFit?.status === 'unmeasurable' &&
                capability.nativeFit.reason === 'MISSING_SUBSET_GLYPHS' &&
                capability.nativeFit.missingCharacters &&
                capability.nativeFit.missingCharacters.length > 0 && (
                  <div className="my-2 rounded bg-rose-100/90 p-2 text-rose-950 dark:bg-rose-950/60 dark:text-rose-200">
                    <span className="font-medium text-[11px]">
                      Characters missing from embedded font subset:
                    </span>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {capability.nativeFit.missingCharacters.map((char, idx) => (
                        <span
                          key={idx}
                          className="rounded border border-rose-300 bg-white px-1.5 py-0.5 font-mono text-[11px] font-bold text-rose-700 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300"
                        >
                          {char === ' ' ? 'SPACE' : char}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              <ul className="mt-1 list-disc space-y-1 pl-4 text-[11px] opacity-90">
                {capability.reasons
                  .slice(0, 4)
                  .map(
                    (
                      reason,
                      index,
                    ) => (
                      <li
                        key={`${reason}-${index}`}
                      >
                        {humanizeReason(
                          reason,
                        )}
                      </li>
                    ),
                  )}
              </ul>
            </div>
          </div>
        </StatusCard>
      )}

      {selectedSpan && workingBytes && (
        <ExistingTextRegionReflowPanel key={selectedSpan.id} span={selectedSpan} pageSpans={inspection.spans}
          pdfBytes={workingBytes} draft={replacementText} disabled={replacing} />
      )}

      {selectedSpan && (
        <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
          <Button
            data-testid="existing-text-delete-btn"
            variant="secondary"
            size="sm"
            className="w-full text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/30 border-rose-200 dark:border-rose-900 flex items-center justify-center gap-1.5"
            disabled={replacing}
            onClick={() => void deleteSpan()}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete text element
          </Button>
        </div>
      )}
    </div>
  );
};

const StatusCard: React.FC<{
  tone:
    | 'neutral'
    | 'success'
    | 'warning'
    | 'danger';
  children: React.ReactNode;
}> = ({
  tone,
  children,
}) => {
  const classes = {
    neutral:
      'border-slate-200 bg-white text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300',
    success:
      'border-emerald-300 bg-emerald-50 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-100',
    warning:
      'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100',
    danger:
      'border-rose-300 bg-rose-50 text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-100',
  } as const;

  return (
    <div
      className={`rounded-md border p-3 text-xs leading-5 ${classes[tone]}`}
    >
      {children}
    </div>
  );
};

function classificationLabel(
  span: ExistingTextSpan,
): string {
  switch (span.editability) {
    case 'native-replacement-candidate':
      return 'Native candidate';
    case 'reconstructed-candidate':
      return 'Reconstructed candidate';
    case 'unsupported':
      return 'Unsupported';
  }
}

function classificationClass(
  span: ExistingTextSpan,
): string {
  const base =
    'rounded-full px-2 py-0.5 text-[10px] font-medium';
  switch (span.editability) {
    case 'native-replacement-candidate':
      return `${base} bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200`;
    case 'reconstructed-candidate':
      return `${base} bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200`;
    case 'unsupported':
      return `${base} bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300`;
  }
}

function truncate(
  value: string,
  max: number,
): string {
  if (value.length <= max) {
    return value;
  }
  return `${value.slice(0, max - 1)}…`;
}

function formatPt(
  value: number,
): string {
  return `${value.toFixed(2)} pt`;
}

function humanizeReason(
  value: string,
): string {
  if (
    /^[A-Z0-9_]+$/.test(value)
  ) {
    return value
      .toLowerCase()
      .replaceAll('_', ' ');
  }
  return value;
}
