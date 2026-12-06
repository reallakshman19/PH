import { useSessionStore } from '@/core/session/store';
import React, { useEffect, useMemo, useState } from 'react';
import { summarizeAppearance, summarizeBulkAppearance } from '@/core/annotations/appearanceQueries';
import { getEditableAppearanceFields, type AppearanceField } from '@/core/annotations/appearanceCapabilities';
import { readAppearanceOpacity, readFillColor, readStrokeColor, readStrokeWidth } from '@/core/annotations/readers';
import { useShallow } from 'zustand/react/shallow';
import { getState as getRedactionState, subscribe as subscribeRedaction } from '@/core/redaction/store';
import { useEditorStore } from '@/core/editor/store';
import { useAnnotationStore } from '@/core/annotations/store';
import { getAnnotationPageVertices } from '@/core/annotations/pointsSpace';
import { mergeConnectedPolylines, orthogonalizePolyline, splitPolylineAtVertex } from '@/core/annotations/vertexEditing';
import {
  STANDARD_ASME_PIPE_SPECS,
  type PipelineRoutingMode,
} from '@/core/pipeline-geometry/types';
import { deriveNextBranchTag } from '@/core/pipeline-geometry/branchHelpers';
import type { AnnotationType, CalloutLeaderBranch, PdfAnnotation } from '@/core/annotations/types';
import { rotateBoxShapeQuarterTurn, rotateInkQuarterTurn, rotateLineQuarterTurn, rotateMarkupQuarterTurn, rotatePolygonQuarterTurn } from '@/core/annotations/geometryTransform';
import {
  hasNativeRichTextSemantics,
  isImportedBoxArtworkReadOnly,
  isImportedStampArtworkReadOnly,
  isNativeRichTextReadOnly,
  isNativeRichCallout,
} from '@/core/annotations/nativeInteropFidelity';
import { ANNOTATION_TYPES } from '@/core/annotations/annotationTypes';
import {
  getAnnotationDefaultFields, readAnnotationDefaultProperties, resetAnnotationToolDefaults,
  saveAnnotationToolDefaults, useAnnotationToolPreferences,
} from '@/core/annotations/toolPreferences';
import { FREE_TEXT_FONTS, freeTextFace, type FreeTextFace } from '@/core/annotations/freeTextTypography';
import { normalizeCalloutTextRuns, replaceCalloutPlainText } from '@/core/annotations/calloutTextRuns';
import { Settings, Palette, Info, ChevronRight, ChevronDown, MessageSquare, FileText, Minus, X, Calculator, ShieldAlert, ShieldCheck, Plus, Trash2 } from 'lucide-react';
import { CalloutInspectorPanel } from '@/components/callout/CalloutInspectorPanel';
import { useCalloutStore } from '@/core/callout/store';
import { WriterV2Inspector } from '@/components/writer-v2/WriterV2Inspector';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import type { ReviewStatus } from '@/core/review/types';
import { getAnnotationReviewStatus } from '@/core/review/annotationReview';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { ExistingTextInspectorTab } from './ExistingTextInspectorTab';
import { openTakeoffWorkspace } from '@/core/cad-modeling/takeoffPresentation';
import { RedactionInspectorTab } from './RedactionInspectorTab';
import { ComplianceInspectorTab } from './ComplianceInspectorTab';


export const InspectorPanel: React.FC<{ onFindReplace?: () => void }> = ({ onFindReplace }) => {
  const { inspectorTab, setInspectorTab, setRightPanelWidth, activeMode } = useEditorStore(useShallow((state) => ({
    inspectorTab: state.inspectorTab,
    setInspectorTab: state.setInspectorTab,
    setRightPanelWidth: state.setRightPanelWidth,
    activeMode: state.activeMode,
  })));
  const {
    annotations,
    selectedAnnotationIds,
    activeAnnotationId,
    updateAnnotation,
    updateManyAnnotations,
    replaceAnnotations,
    deleteSelection,
    setReviewStatusForSelection,
    toggleLockSelection,
  } = useAnnotationStore(useShallow((state) => ({
    annotations: state.annotations,
    selectedAnnotationIds: state.selectedAnnotationIds,
    activeAnnotationId: state.activeAnnotationId,
    updateAnnotation: state.updateAnnotation,
    updateManyAnnotations: state.updateManyAnnotations,
    replaceAnnotations: state.replaceAnnotations,
    deleteSelection: state.deleteSelection,
    setReviewStatusForSelection: state.setReviewStatusForSelection,
    toggleLockSelection: state.toggleLockSelection,
  })));

  const calloutSelectedIds = useCalloutStore(s => s.selectedIds);
  const calloutActiveTool = useCalloutStore(s => s.activeTool);
  const writerV2SelectedIds = useWriterV2Store((s) => s.selectedIds);
  const writerV2ActiveId = useWriterV2Store((s) => s.activeId);
  const writerV2HasHidden = useWriterV2Store((s) => s.elements.some((el) => el.hidden));
  const hasWriterV2Selection = writerV2SelectedIds.length > 0 || writerV2ActiveId !== null;
  const writerV2SelectionKey = `${writerV2ActiveId ?? ''}:${writerV2SelectedIds.join(',')}:${writerV2HasHidden ? 1 : 0}`;
  const [dismissedWriterV2Key, setDismissedWriterV2Key] = useState<string | null>(null);
  const [redactionCount, setRedactionCount] = useState(() => getRedactionState().regions.length);
  useEffect(() => subscribeRedaction(() => setRedactionCount(getRedactionState().regions.length)), []);
  const showWriterV2Inspector =
    (hasWriterV2Selection || (activeMode === 'write' && writerV2HasHidden)) &&
    dismissedWriterV2Key !== writerV2SelectionKey;

  const selection = useMemo(
    () => annotations.filter((annotation) => selectedAnnotationIds.includes(annotation.id)),
    [annotations, selectedAnnotationIds],
  );

  const activeAnnotation =
    annotations.find((annotation) => annotation.id === activeAnnotationId) ?? selection[0] ?? null;

  // Only show the legacy writer inspector in write mode when a legacy writer element is selected and no V2 element is active
  const isCalloutActive = activeMode === 'write' && ['select', 'place-text', 'place-image', 'place-table'].includes(calloutActiveTool);
  if (isCalloutActive && calloutSelectedIds.length > 0 && !hasWriterV2Selection) {
    return <CalloutInspectorPanel />;
  }

  const tabs = [
    { id: 'properties', icon: Settings, label: 'Properties' },
    { id: 'text', icon: FileText, label: 'PDF text' },
    { id: 'style', icon: Palette, label: 'Style' },
    { id: 'history', icon: Info, label: 'Metadata' },
    { id: 'review', icon: MessageSquare, label: 'Review' },
    { id: 'takeoff', icon: Calculator, label: 'Takeoff' },
    { id: 'redaction', icon: ShieldAlert, label: 'Redaction' },
    { id: 'compliance', icon: ShieldCheck, label: 'PDF/A & Compliance' },
  ] as const;

  return (
    <div className="flex flex-col h-full bg-slate-50 dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800 shrink-0">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300">
          Inspector
        </h2>
        <Tooltip content="Collapse inspector">
          <Button
            data-testid="inspector-collapse-btn"
            variant="ghost"
            size="icon"
            aria-label="Collapse inspector"
            className="hidden h-6 w-6 -mr-2 md:inline-flex"
            onClick={() => setRightPanelWidth(0)}
          >
            <ChevronRight className="w-4 h-4" />
          </Button>
        </Tooltip>
      </div>

      <div className="px-4 py-2 text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
        {showWriterV2Inspector
          ? 'Write Studio Element'
          : inspectorTab === 'text'
          ? 'Current page PDF text'
          : inspectorTab === 'takeoff'
            ? 'Bill of Materials & Quantity Takeoff'
            : inspectorTab === 'redaction'
              ? 'Secure Content Redaction'
              : inspectorTab === 'compliance'
                ? 'ISO 19005 PDF/A Archival Preflight'
              : selection.length > 1
                ? `${selection.length} annotations selected`
                : activeAnnotation
                  ? '1 annotation selected'
                  : 'No selection'}
      </div>

      <div className="flex items-center p-2 border-b border-slate-200 dark:border-slate-800 shrink-0">
        <div className="flex bg-slate-200/50 dark:bg-slate-800/50 p-1 rounded-md w-full">
          {tabs.map((tab) => {
            const isActive = !showWriterV2Inspector && inspectorTab === tab.id;
            const Icon = tab.icon;
            return (
              <div key={tab.id} className="flex-1">
                <Tooltip content={tab.label}>
                  <button
                    onClick={() => {
                      if (tab.id === 'takeoff') {
                        openTakeoffWorkspace();
                        useEditorStore.getState().setMobileSheetOpen(false);
                        return;
                      }
                      setDismissedWriterV2Key(writerV2SelectionKey);
                      setInspectorTab(tab.id);
                    }}
                    className={`relative w-full flex items-center justify-center py-1.5 rounded-sm transition-colors ${
                      isActive
                        ? 'bg-white dark:bg-slate-700 shadow-sm text-slate-900 dark:text-white'
                        : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
                    }`}
                    title={tab.label}
                  >
                    <Icon className="w-4 h-4" />
                    {tab.id === 'redaction' && redactionCount > 0 && (
                      <span
                        data-testid="redaction-tab-badge"
                        className="absolute -top-0.5 right-0.5 min-w-[14px] h-3.5 px-1 rounded-full bg-red-600 text-white text-[9px] font-bold leading-none flex items-center justify-center"
                      >
                        {redactionCount}
                      </span>
                    )}
                  </button>
                </Tooltip>
              </div>
            );
          })}
        </div>
      </div>

      <div className="flex-1 overflow-auto relative">
        {showWriterV2Inspector ? (
          <WriterV2Inspector embedded />
        ) : (
          <>
            {!activeAnnotation && inspectorTab !== 'text' && inspectorTab !== 'takeoff' && inspectorTab !== 'redaction' && inspectorTab !== 'compliance' && (
          <div className="h-full flex items-center justify-center p-6">
            <div className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 text-center">
              <div className="mx-auto mb-3 h-10 w-10 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 flex items-center justify-center">
                <Settings className="w-5 h-5" />
              </div>
              <div className="text-sm font-medium text-slate-800 dark:text-slate-100">No selection</div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Select an annotation to edit it.
              </div>
            </div>
          </div>
        )}

        {activeAnnotation && inspectorTab === 'properties' && (
          <PropertiesTab
            annotation={activeAnnotation}
            selection={selection}
            updateAnnotation={updateAnnotation}
            replaceAnnotations={replaceAnnotations}
            deleteSelection={deleteSelection}
            setReviewStatusForSelection={setReviewStatusForSelection}
            toggleLockSelection={toggleLockSelection}
          />
        )}

        {activeAnnotation && inspectorTab === 'style' && (
          selection.length > 1 ? <BulkAppearanceTab selection={selection} /> : <StyleTab
            annotation={activeAnnotation}
            singleSelection={selection.length === 1 && selection[0].id === activeAnnotation.id}
          />
        )}

        {activeAnnotation && inspectorTab === 'history' && (
          <MetadataTab annotation={activeAnnotation} />
        )}

        {inspectorTab === 'text' && (
          <ExistingTextInspectorTab onFindReplace={onFindReplace} />
        )}

        {inspectorTab === 'review' && (
          <ReviewTab
            activeAnnotation={activeAnnotation}
            selection={selection}
            updateAnnotation={updateAnnotation}
            updateManyAnnotations={updateManyAnnotations}
          />
        )}

        {inspectorTab === 'redaction' && (
          <RedactionInspectorTab />
        )}

        {inspectorTab === 'compliance' && (
          <ComplianceInspectorTab />
        )}
          </>
        )}
      </div>
    </div>
  );
};

const Section: React.FC<{
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}> = ({ title, defaultOpen = true, children }) => {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-slate-200 dark:border-slate-800">
      <button
        className="w-full flex items-center justify-between px-4 py-2.5 text-[10px] font-bold uppercase tracking-widest text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 transition-colors"
        onClick={() => setOpen(!open)}
      >
        {title}
        <ChevronDown className={`w-3 h-3 transition-transform ${open ? '' : '-rotate-90'}`} />
      </button>
      {open && <div className="px-4 pb-4 space-y-3">{children}</div>}
    </div>
  );
};

const ReviewTab: React.FC<{
  activeAnnotation: PdfAnnotation | null;
  selection: PdfAnnotation[];
  updateAnnotation: (id: string, data: Partial<PdfAnnotation>) => void;
  updateManyAnnotations: (updates: Array<{ id: string; data: Partial<PdfAnnotation> }>) => void;
}> = ({ activeAnnotation, selection, updateAnnotation, updateManyAnnotations }) => {
  if (selection.length > 1) {
    return (
      <div className="p-4 space-y-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">Bulk Actions</h3>
        <p className="text-xs text-slate-500 mb-4">{selection.length} annotations selected</p>
        <div className="flex flex-col gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              const patches = selection.map(a => ({
                id: a.id,
                data: {
                  data: {
                    ...a.data,
                    review: {
                      ...(a.data.review || { author: 'Unknown', createdAt: Date.now(), replies: [] }),
                      status: 'resolved' as ReviewStatus,
                      updatedAt: Date.now()
                    }
                  }
                }
              }));
              updateManyAnnotations(patches);
            }}
          >
            Resolve All
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              const patches = selection.map(a => ({
                id: a.id,
                data: {
                  data: {
                    ...a.data,
                    review: {
                      ...(a.data.review || { author: 'Unknown', createdAt: Date.now(), replies: [] }),
                      status: 'open' as ReviewStatus,
                      updatedAt: Date.now()
                    }
                  }
                }
              }));
              updateManyAnnotations(patches);
            }}
          >
            Reopen All
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => {
              const patches = selection.map(a => ({
                id: a.id,
                data: {
                  data: {
                    ...a.data,
                    review: {
                      ...(a.data.review || { author: 'Unknown', createdAt: Date.now(), replies: [] }),
                      status: 'rejected' as ReviewStatus,
                      updatedAt: Date.now()
                    }
                  }
                }
              }));
              updateManyAnnotations(patches);
            }}
          >
            Reject All
          </Button>
        </div>
      </div>
    );
  }

  if (!activeAnnotation) return null;

  return (
    <div className="p-4 space-y-6">
      <Section title="Review Status">
        <LabeledSelect
          label="Status"
          value={getAnnotationReviewStatus(activeAnnotation)}
          onChange={(value) => {
            updateAnnotation(activeAnnotation.id, {
              data: {
                ...activeAnnotation.data,
                review: {
                  ...(activeAnnotation.data.review || { author: 'Current User', createdAt: Date.now(), replies: [] }),
                  status: value as ReviewStatus,
                  updatedAt: Date.now()
                }
              }
            });
          }}
          options={[
            { label: 'Open', value: 'open' },
            { label: 'Resolved', value: 'resolved' },
            { label: 'Rejected', value: 'rejected' },
          ]}
        />

        <LabeledInputShell label="Author">
          <input
            type="text"
            className={baseInputClass}
            value={activeAnnotation.data.review?.author || ''}
            placeholder="e.g. Alice"
            onChange={(e) => {
              updateAnnotation(activeAnnotation.id, {
                data: {
                  ...activeAnnotation.data,
                  review: {
                    ...(activeAnnotation.data.review || { status: 'open' as ReviewStatus, createdAt: Date.now(), replies: [] }),
                    author: e.target.value,
                    updatedAt: Date.now()
                  }
                }
              });
            }}
          />
        </LabeledInputShell>

        <LabeledInputShell label="Title (Optional)">
          <input
            type="text"
            className={baseInputClass}
            value={activeAnnotation.data.review?.title || ''}
            placeholder="Review Title"
            onChange={(e) => {
              updateAnnotation(activeAnnotation.id, {
                data: {
                  ...activeAnnotation.data,
                  review: {
                    ...(activeAnnotation.data.review || { author: 'Current User', status: 'open' as ReviewStatus, createdAt: Date.now(), replies: [] }),
                    title: e.target.value,
                    updatedAt: Date.now()
                  }
                }
              });
            }}
          />
        </LabeledInputShell>

        <LabeledInputShell label="Category (Optional)">
          <input
            type="text"
            className={baseInputClass}
            value={activeAnnotation.data.review?.category || ''}
            placeholder="e.g. Design, Grammar"
            onChange={(e) => {
              updateAnnotation(activeAnnotation.id, {
                data: {
                  ...activeAnnotation.data,
                  review: {
                    ...(activeAnnotation.data.review || { author: 'Current User', status: 'open' as ReviewStatus, createdAt: Date.now(), replies: [] }),
                    category: e.target.value,
                    updatedAt: Date.now()
                  }
                }
              });
            }}
          />
        </LabeledInputShell>
      </Section>

    </div>
  );
};

const PropertiesTab: React.FC<{
  annotation: PdfAnnotation;
  selection: PdfAnnotation[];
  updateAnnotation: (id: string, data: Partial<PdfAnnotation>) => void;
  replaceAnnotations: (removeIds: string[], insertBatch: PdfAnnotation[], historyLabel?: string) => void;
  deleteSelection: () => void;
  setReviewStatusForSelection: (status: 'open' | 'resolved' | 'rejected') => void;
  toggleLockSelection: () => void;
}> = ({
  annotation,
  selection,
  updateAnnotation,
  replaceAnnotations,
  deleteSelection,
  setReviewStatusForSelection,
  toggleLockSelection,
}) => {
  const [splitVertexIdx, setSplitVertexIdx] = useState(1);
  const vertices = getAnnotationPageVertices(annotation);
  const isLinearCad =
    annotation.type === 'perimeter-takeoff' ||
    annotation.type === 'line' ||
    annotation.type === 'arrow';
  const mergeCandidate =
    selection.length === 2
      ? mergeConnectedPolylines(selection[0], selection[1], 12)
      : null;
  const richTextReadOnly = isNativeRichTextReadOnly(annotation);
  const richTextStructuralReadOnly = hasNativeRichTextSemantics(annotation);
  const stampArtworkReadOnly = isImportedStampArtworkReadOnly(annotation);
  const boxArtworkReadOnly = isImportedBoxArtworkReadOnly(annotation);
  const shapeRotation = annotation.type === 'ink' ? rotateInkQuarterTurn(annotation)
    : annotation.type === 'shape-polygon' ? rotatePolygonQuarterTurn(annotation)
    : annotation.type === 'shape-rect' || annotation.type === 'shape-ellipse' || annotation.type === 'shape-cloud' ? rotateBoxShapeQuarterTurn(annotation)
    : annotation.type === 'highlight' || annotation.type === 'underline' || annotation.type === 'strikeout' || annotation.type === 'squiggly' || annotation.type === 'redaction' ? rotateMarkupQuarterTurn(annotation)
    : annotation.type === 'line' || annotation.type === 'arrow' ? rotateLineQuarterTurn(annotation) : null;

  const updateRect = (key: 'x' | 'y' | 'width' | 'height', value: string) => {
    const next = Number(value);
    if (Number.isNaN(next)) {
      return;
    }
    updateAnnotation(annotation.id, {
      rect: {
        ...annotation.rect,
        [key]: next,
      },
    });
  };

  return (
    <div className="p-4 space-y-4">
      <div className="flex items-center justify-between">
        <SectionTitle title="General" />
        <Button variant="ghost" size="sm" onClick={deleteSelection} className="text-red-600">
          Delete
        </Button>
      </div>

      {selection.length > 1 && <GroupGeometryControls />}
      {selection.length > 1 && <p className="text-xs text-slate-500">Individual fields below edit the active annotation only.</p>}
      <LabeledSelect
        label="Type"
        value={annotation.type}
        disabled={richTextStructuralReadOnly || stampArtworkReadOnly || boxArtworkReadOnly}
        onChange={(value) => updateAnnotation(annotation.id, { type: value as AnnotationType })}
        options={ANNOTATION_TYPES.map((type) => ({ label: type, value: type }))}
      />

      <TwoColumnRow>
        <LabeledNumberInput label="X" value={annotation.rect.x} onChange={(v) => updateRect('x', v)} />
        <LabeledNumberInput label="Y" value={annotation.rect.y} onChange={(v) => updateRect('y', v)} />
      </TwoColumnRow>

      <TwoColumnRow>
        <LabeledNumberInput label="Width" value={annotation.rect.width} disabled={annotation.data.nativeCalloutResizeReadOnly} onChange={(v) => updateRect('width', v)} />
        <LabeledNumberInput label="Height" value={annotation.rect.height} disabled={annotation.data.nativeCalloutResizeReadOnly} onChange={(v) => updateRect('height', v)} />
      </TwoColumnRow>

      {annotation.type === 'callout' && annotation.data.nativeCalloutLeaderReadOnly && (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          The arrow and bend are locked because they are part of this callout’s original drawing.
        </p>
      )}
      {annotation.type === 'callout' && annotation.data.nativeCalloutResizeReadOnly && (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          This callout’s artwork requires its original text box size.
        </p>
      )}

      {annotation.type === 'stamp' ? <LabeledNumberInput
        label="Rotation"
        value={typeof annotation.data.rotation === 'number' ? annotation.data.rotation : 0}
        disabled={annotation.data.nativeStampAppearanceKind === 'imported'
          && (!annotation.data.hasCustomAppearance || Boolean(annotation.data.nativeStampRotationReadOnly))}
        onChange={(value) => {
          const next = Number(value);
          if (Number.isNaN(next)) {
            return;
          }
          updateAnnotation(annotation.id, {
            data: { ...annotation.data, rotation: next },
          });
        }}
      /> : annotation.type === 'textbox' || annotation.type === 'callout' ? (
        <LabeledSelect label="Rotation" value={String(annotation.data.rotation ?? 0)}
          onChange={(value) => updateAnnotation(annotation.id, { data: { ...annotation.data, rotation: Number(value) } })}
          options={[0, 90, 180, 270].map((angle) => ({ label: `${angle}°`, value: String(angle) }))} />
      ) : annotation.type === 'shape-polygon' || annotation.type === 'shape-rect' || annotation.type === 'shape-ellipse' || annotation.type === 'shape-cloud' || annotation.type === 'ink' || annotation.type === 'line' || annotation.type === 'arrow' || annotation.type === 'highlight' || annotation.type === 'underline' || annotation.type === 'strikeout' || annotation.type === 'squiggly' || annotation.type === 'redaction' ? (
        <div>
          <Button variant="secondary" size="sm" disabled={!shapeRotation} onClick={() => {
            if (shapeRotation) updateAnnotation(annotation.id, shapeRotation);
          }}>Rotate 90° clockwise</Button>
          {!shapeRotation && <p className="mt-1 text-xs text-slate-500">This annotation cannot be rotated safely with its current geometry or appearance.</p>}
        </div>
      ) : <p className="text-xs text-slate-500">Individual rotation is currently available for stamps, text boxes, callouts, shapes, ink, lines and arrows.</p>}

      {(annotation.type === 'shape-rect' || annotation.type === 'shape-ellipse' || annotation.type === 'shape-cloud') && annotation.data.nativeBoxShapeImported && <p className="text-xs text-slate-500">
        Imported shape artwork may look different here. Its original appearance is preserved in the saved PDF when supported.
      </p>}

      <LabeledSelect
        label="Review Status"
        value={getAnnotationReviewStatus(annotation)}
        onChange={(value) =>
          setReviewStatusForSelection(value as 'open' | 'resolved' | 'rejected')
        }
        options={[
          { label: 'open', value: 'open' },
          { label: 'resolved', value: 'resolved' },
          { label: 'rejected', value: 'rejected' },
        ]}
      />

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={annotation.data.locked === true}
          onChange={() => toggleLockSelection()}
        />
        Locked
      </label>

      {isTextLike(annotation.type) && (
        richTextReadOnly ? (
          <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
            <div className="font-medium">Native rich text</div>
            <div className="whitespace-pre-wrap break-words text-xs">
              {typeof annotation.data.text === 'string' ? annotation.data.text : ''}
            </div>
            <p className="text-xs opacity-80">
              Editing retains supported native rich-text styles. The saved appearance uses equivalent standard PDF fonts; unsupported rich-text structures are protected.
            </p>
            <button
              type="button"
              className="mt-1 px-2.5 py-1 text-xs font-medium rounded border border-amber-400 bg-white dark:bg-slate-800 text-amber-900 dark:text-amber-100 hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors"
              onClick={() => {
                updateAnnotation(annotation.id, {
                  data: {
                    ...annotation.data,
                    nativeInterop: {
                      fidelityClass: 'MUTATED_USER_EDIT',
                      reason: 'USER_EDITED',
                      richText: true,
                    },
                  },
                });
              }}
            >
              Edit text (retain styles)
            </button>
          </div>
        ) : (
          <LabeledTextarea
            label="Text"
            value={typeof annotation.data.text === 'string' ? annotation.data.text : ''}
            disabled={stampArtworkReadOnly}
            onChange={(value) => {
              const runs = annotation.type === 'callout'
                ? normalizeCalloutTextRuns(annotation.data.calloutTextRuns, annotation.data.text ?? '') : undefined;
              updateAnnotation(annotation.id, {
                data: {
                  ...annotation.data,
                  text: value,
                  ...(runs && { calloutTextRuns: replaceCalloutPlainText(runs, value) }),
                },
              });
            }}
          />
        )
      )}

      {isLinearCad && (
        <div
          data-testid="inspector-cad-pipe-section"
          className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5"
        >
          <div className="flex items-center justify-between">
            <SectionTitle title="CAD / Pipe Run" />
            <span className="text-[11px] font-mono text-slate-500">
              {vertices.length} vertices
            </span>
          </div>

          <LabeledInputShell label="Branch / Line Tag">
            <input
              type="text"
              aria-label="Branch / Line Tag"
              value={typeof annotation.data.branchName === 'string' ? annotation.data.branchName : (typeof annotation.data.text === 'string' ? annotation.data.text : '')}
              placeholder='e.g. 4"-P-101-CS'
              onChange={(e) =>
                updateAnnotation(annotation.id, {
                  data: {
                    ...annotation.data,
                    branchName: e.target.value,
                    text: e.target.value,
                  },
                })
              }
              className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
            />
          </LabeledInputShell>

          <LabeledNumberInput
            label="Elevation Z (mm)"
            value={typeof annotation.data.elevationZ === 'number' ? annotation.data.elevationZ : 100000}
            onChange={(val) => {
              const next = Number(val);
              if (Number.isNaN(next)) return;
              updateAnnotation(annotation.id, {
                data: { ...annotation.data, elevationZ: next },
              });
            }}
          />

          <div className="flex items-center justify-between gap-2 text-xs">
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                data-testid="inspector-is-pipe-run-checkbox"
                checked={
                  annotation.type === 'perimeter-takeoff'
                    ? annotation.data.isPipeRun !== false
                    : annotation.data.isPipeRun === true
                }
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateAnnotation(annotation.id, {
                    data: {
                      ...annotation.data,
                      isPipeRun: checked,
                      ...(checked && !annotation.data.branchName
                        ? { branchName: deriveNextBranchTag('/CUSTOM-4"-PIPE/B1', useAnnotationStore.getState().annotations) }
                        : {}),
                    },
                  });
                }}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span>Pipe Run (CAESAR II)</span>
            </label>
            <button
              type="button"
              data-testid="inspector-assign-new-branch-btn"
              onClick={() => {
                const nextTag = deriveNextBranchTag(
                  annotation.data.branchName ?? '/CUSTOM-4"-PIPE/B1',
                  useAnnotationStore.getState().annotations,
                );
                updateAnnotation(annotation.id, {
                  data: {
                    ...annotation.data,
                    branchName: nextTag,
                    text: nextTag,
                    isPipeRun: true,
                  },
                });
              }}
              className="px-2 py-0.5 rounded text-[11px] font-medium bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800 hover:bg-purple-100"
            >
              Assign New Branch
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <LabeledInputShell label="Pipe Size (NPS)">
              <select
                aria-label="Pipe Size (NPS)"
                value={
                  Object.values(STANDARD_ASME_PIPE_SPECS).find(
                    (s) => Math.abs(s.dnMm - (annotation.data.boreMm ?? 100)) < 0.5,
                  )?.nps ?? 'custom'
                }
                onChange={(e) => {
                  const spec = Object.values(STANDARD_ASME_PIPE_SPECS).find((s) => s.nps === e.target.value);
                  if (!spec) return;
                  updateAnnotation(annotation.id, {
                    data: {
                      ...annotation.data,
                      boreMm: spec.dnMm,
                      outerDiameterMm: spec.outerDiameterMm,
                      wallThickness: spec.wallThicknessStdMm,
                      isPipeRun: true,
                    },
                  });
                }}
                className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
              >
                {Object.values(STANDARD_ASME_PIPE_SPECS).map((s) => (
                  <option key={s.nps} value={s.nps}>
                    {s.nps} ({s.dnMm} mm)
                  </option>
                ))}
                <option value="custom">Custom</option>
              </select>
            </LabeledInputShell>
            <LabeledInputShell label="3D Routing">
              <select
                aria-label="Run 3D Routing Mode"
                value={annotation.data.routingMode ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  updateAnnotation(annotation.id, {
                    data: {
                      ...annotation.data,
                      routingMode: val ? (val as PipelineRoutingMode) : undefined,
                    },
                  });
                }}
                className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
              >
                <option value="">Sheet Default</option>
                <option value="plan">Plan (2D)</option>
                <option value="isometric">ISO (3D Riser)</option>
              </select>
            </LabeledInputShell>
            <LabeledNumberInput
              label="Bore (mm)"
              value={typeof annotation.data.boreMm === 'number' ? annotation.data.boreMm : 100}
              onChange={(val) => {
                const next = Number(val);
                if (!Number.isFinite(next) || next <= 0) return;
                const spec = Object.values(STANDARD_ASME_PIPE_SPECS).find(
                  (s) => Math.abs(s.dnMm - next) < 0.5,
                );
                updateAnnotation(annotation.id, {
                  data: {
                    ...annotation.data,
                    boreMm: next,
                    outerDiameterMm: spec ? spec.outerDiameterMm : undefined,
                    ...(spec ? { wallThickness: spec.wallThicknessStdMm } : {}),
                  },
                });
              }}
            />
            <LabeledNumberInput
              label="Wall (mm)"
              value={typeof annotation.data.wallThickness === 'number' ? annotation.data.wallThickness : 6.02}
              onChange={(val) => {
                const next = Number(val);
                if (!Number.isFinite(next) || next <= 0) return;
                updateAnnotation(annotation.id, {
                  data: { ...annotation.data, wallThickness: next },
                });
              }}
            />
            <LabeledNumberInput
              label="P1 (bar)"
              value={
                typeof annotation.data.pipingP1 === 'number'
                  ? annotation.data.pipingP1
                  : (typeof annotation.data.p1 === 'number' ? annotation.data.p1 : 16)
              }
              onChange={(val) => {
                const next = Number(val);
                if (!Number.isFinite(next)) return;
                updateAnnotation(annotation.id, {
                  data: { ...annotation.data, pipingP1: next },
                });
              }}
            />
            <LabeledNumberInput
              label="T1 (°C)"
              value={typeof annotation.data.t1 === 'number' ? annotation.data.t1 : 150}
              onChange={(val) => {
                const next = Number(val);
                if (!Number.isFinite(next)) return;
                updateAnnotation(annotation.id, {
                  data: { ...annotation.data, t1: next },
                });
              }}
            />
            <LabeledNumberInput
              label="Fluid (kg/m³)"
              value={typeof annotation.data.fluidDensity === 'number' ? annotation.data.fluidDensity : 1000}
              onChange={(val) => {
                const next = Number(val);
                if (!Number.isFinite(next) || next < 0) return;
                updateAnnotation(annotation.id, {
                  data: { ...annotation.data, fluidDensity: next },
                });
              }}
            />
          </div>

          {typeof annotation.data.cadLayerName === 'string' && annotation.data.cadLayerName && (
            <div className="text-[11px] text-slate-500">
              CAD Layer: <span className="font-mono text-slate-700 dark:text-slate-300">{annotation.data.cadLayerName}</span>
            </div>
          )}

          {vertices.length >= 3 && annotation.type !== 'arrow' && annotation.data.locked !== true && (
            <div className="flex items-center gap-1.5">
              <select
                aria-label="Split Vertex Index"
                value={Math.min(Math.max(1, splitVertexIdx), vertices.length - 2)}
                onChange={(e) => setSplitVertexIdx(Number(e.target.value))}
                className="flex-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1"
              >
                {vertices.slice(1, -1).map((_, idx) => (
                  <option key={idx + 1} value={idx + 1}>
                    Vertex #{idx + 2}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="split-polyline-btn"
                onClick={() => {
                  const targetIdx = Math.min(Math.max(1, splitVertexIdx), vertices.length - 2);
                  const parts = splitPolylineAtVertex(annotation, targetIdx);
                  if (parts) {
                    replaceAnnotations([annotation.id], parts, 'Split polyline run');
                  }
                }}
              >
                Split Run
              </Button>
            </div>
          )}

          {annotation.data.locked !== true && vertices.length >= 2 && (
            <div className="grid grid-cols-2 gap-1.5">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="clean-ortho-run-btn"
                title="Snap nearly horizontal/vertical segments to 90° and remove redundant vertices"
                onClick={() => {
                  const patch = orthogonalizePolyline(annotation, { stepDeg: 90 });
                  if (patch) {
                    updateAnnotation(annotation.id, {
                      rect: patch.rect,
                      data: {
                        ...annotation.data,
                        points: patch.points,
                        coordinateSpace: patch.coordinateSpace,
                      },
                    });
                  }
                }}
              >
                Snap Ortho (90°)
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="clean-iso-run-btn"
                title="Snap segments to 45° isometric angles and remove redundant vertices"
                onClick={() => {
                  const patch = orthogonalizePolyline(annotation, { stepDeg: 45 });
                  if (patch) {
                    updateAnnotation(annotation.id, {
                      rect: patch.rect,
                      data: {
                        ...annotation.data,
                        points: patch.points,
                        coordinateSpace: patch.coordinateSpace,
                      },
                    });
                  }
                }}
              >
                Snap Iso (45°)
              </Button>
            </div>
          )}

          {mergeCandidate && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="merge-polylines-btn"
              onClick={() => {
                replaceAnnotations(
                  [selection[0].id, selection[1].id],
                  [mergeCandidate],
                  'Merge pipe runs',
                );
              }}
              className="w-full"
            >
              Merge 2 Selected Runs
            </Button>
          )}
        </div>
      )}
    </div>
  );
};

const AnnotationDefaultControls: React.FC<{
  annotation: PdfAnnotation;
  pendingStyleEdit: React.RefObject<Promise<boolean> | null>;
}> = ({ annotation, pendingStyleEdit }) => {
  const { type, id } = annotation;
  const storage = useAnnotationToolPreferences((state) => state.storage);
  const hasDefault = useAnnotationToolPreferences((state) => Boolean(state.tools[type]?.defaults));
  const [includeWording, setIncludeWording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const canCapture = Object.keys(readAnnotationDefaultProperties(type, annotation.data)).length > 0 || includeWording;

  const saveDefaults = async () => {
    setBusy(true);
    setStatus(null);
    try {
      await pendingStyleEdit.current;
      const current = useAnnotationStore.getState();
      const selected = current.selectedAnnotationIds.length === 1 && current.selectedAnnotationIds[0] === id
        ? current.annotations.find((item) => item.id === id && item.type === type) : undefined;
      if (!selected) throw new Error('Select one annotation to save its default properties.');
      if (Object.keys(readAnnotationDefaultProperties(type, selected.data)).length === 0 && !includeWording) {
        throw new Error('Choose at least one supported style before saving a default.');
      }
      await saveAnnotationToolDefaults(type, selected.data, includeWording);
      setIncludeWording(false);
      setStatus({ text: 'Default properties saved for new annotations of this type.' });
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : 'The default properties could not be saved.', error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Tool Defaults">
      {type === 'stamp' && !annotation.data.stampImageDataUrl && (
        <label className="flex items-start gap-2 text-xs mb-3">
          <input type="checkbox" checked={includeWording} disabled={busy} onChange={(event) => setIncludeWording(event.target.checked)} />
          Also reuse stamp wording
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" disabled={busy || storage === 'loading' || !canCapture} onClick={() => void saveDefaults()}>
          Set as default properties
        </Button>
        {hasDefault && (
          <Button variant="ghost" size="sm" disabled={busy || storage === 'loading'} onClick={() => {
            setBusy(true);
            void resetAnnotationToolDefaults(type).then(() => {
              setStatus({ text: 'Built-in defaults restored for this tool.' });
              setBusy(false);
            });
          }}>
            Reset default properties
          </Button>
        )}
      </div>
      {storage === 'session-only' && <p className="mt-2 text-xs text-slate-500" role="status">Browser storage is unavailable. Defaults apply for this session.</p>}
      {status && <p className="mt-2 text-xs" role={status.error ? 'alert' : 'status'}>{status.text}</p>}
    </Section>
  );
};


const GroupGeometryControls: React.FC = () => {
  const [percent,setPercent]=React.useState('125');
  const [notice,setNotice]=React.useState('');
  const apply=async (transform: import('@/core/annotations/geometryTransform').AnnotationGroupTransform)=>{
    const result=await useAnnotationStore.getState().transformSelection(transform);
    const changed=result.items.filter(item=>item.status==='changed').length;
    setNotice(`${changed}/${result.items.length} changed; other objects retained.`);
  };
  return <Section title="Group geometry">
    <p className="text-xs text-slate-500">Transforms use a common pivot per page. Fixed-size or unsupported artwork is preserved.</p>
    <Button variant="secondary" size="sm" onClick={()=>void apply({kind:'rotate-clockwise'})}>Rotate selection 90° clockwise</Button>
    <LabeledNumberInput label="Scale (%)" value={Number(percent)} onChange={setPercent}/>
    <Button variant="secondary" size="sm" onClick={()=>{
      const scale=Number(percent)/100;
      if(Number.isFinite(scale)&&scale>0)void apply({kind:'resize',scaleX:scale,scaleY:scale});
    }}>Resize selection</Button>
    {notice&&<p role="status" className="text-xs text-slate-500">{notice}</p>}
  </Section>;
};

const BulkAppearanceTab: React.FC<{ selection: PdfAnnotation[] }> = ({ selection }) => {
  const fields = useMemo(() => summarizeBulkAppearance(selection), [selection]);
  const [notice, setNotice] = React.useState('');
  const apply = async (entry: ReturnType<typeof summarizeBulkAppearance>[number], value: string | number) => {
    const result = await useAnnotationStore.getState().applyAppearanceBatch(
      entry.ids.map(id=>({id,patch:{[entry.field]:value}})),
      'Edit selected annotation properties',
    );
    const count = (status: typeof result.items[number]['status']) => result.items.filter(item=>item.status===status).length;
    setNotice(`${count('changed')} changed; ${count('locked')} locked; ${count('unchanged-or-unsupported')} unchanged or unsupported; ${count('missing')} missing; ${count('unresolved')} unresolved. Original objects retained where not changed.`);
  };
  const renderField = (entry: ReturnType<typeof summarizeBulkAppearance>[number]) => {
    const common = entry.ids.length === selection.length;
    const label = entry.label + (common ? '' : ` (${entry.ids.length}/${selection.length})`);
    const field = entry.field;
    if (field === 'backgroundColor' || field === 'borderColor' || field === 'textColor') {
      return <LabeledColorInput label={label} mixed={entry.mixed} value={readColor(entry.value, '#000000')} onChange={v => void apply(entry,v)} />;
    }
    if (field === 'borderWidth' || field === 'fontSize' || field === 'opacity') {
      return <LabeledNumberInput label={field === 'opacity' ? label + ' (%)' : label} mixed={entry.mixed}
        value={Number(entry.value) * (field === 'opacity' ? 100 : 1)}
        onChange={v => { const n = Number(v); if (Number.isFinite(n) && n >= 0 && (field !== 'opacity' || n <= 100) && (field !== 'fontSize' || n > 0)) void apply(entry,field === 'opacity' ? n/100 : n); }} />;
    }
    const choices: Partial<Record<AppearanceField, string[]>> = {
      borderStyle: ['solid','dashed','dotted'], fontWeight: ['normal','bold'], fontStyle: ['normal','italic'],
      textAlign: ['left','center','right'], lineStartCap: ['none','arrow','circle','square'],
      lineEndCap: ['none','arrow','circle','square'], arrowHead: ['open','filled','circle','square','slash','diamond','none'],
    };
    if (field === 'fontFamily') return <LabeledSelect label={label} mixed={entry.mixed} value={freeTextFace(String(entry.value ?? ''))}
      options={Object.entries(FREE_TEXT_FONTS).map(([value,font]) => ({value,label:font.label}))}
      onChange={v => void apply(entry,FREE_TEXT_FONTS[v as FreeTextFace].css)} />;
    if (!choices[field]) return null;
    return <LabeledSelect label={label} mixed={entry.mixed} value={String(entry.value ?? '')}
      options={choices[field]!.map(value => ({value,label:value}))} onChange={v => void apply(entry,v)} />;
  };
  const common = fields.filter(f => f.ids.length === selection.length);
  const subset = fields.filter(f => f.ids.length < selection.length);
  return <div className="p-4 space-y-3" data-testid="bulk-annotation-appearance">
    <p className="text-xs text-slate-500">{selection.length} annotations selected. Mixed values are preserved until explicitly changed.</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="ghost" onClick={() => {
        const state = useAnnotationStore.getState();
        state.setSelection(state.annotations.filter(a=>a.pageNumber===useSessionStore.getState().viewState.currentPage).map(a=>a.id));
      }}>Select page</Button>
      <Button size="sm" variant="ghost" onClick={() => {
        const state = useAnnotationStore.getState();
        state.setSelection(state.annotations.map(a=>a.id));
      }}>Select document</Button>
    </div>
    <Section title="Common properties">
      {common.length ? common.map(f => <div key={f.key}>{renderField(f)}</div>) : <p className="text-xs text-slate-500">No common appearance fields.</p>}
    </Section>
    {subset.length > 0 && <Section title="Compatible subsets">{subset.map(f => <div key={f.key}>{renderField(f)}</div>)}</Section>}
    {notice && <p role="status" className="text-xs text-slate-500">{notice}</p>}
    <p className="text-xs text-slate-500">Individual text, leader geometry and unrelated fields remain unchanged.</p>
  </div>;
};

const StyleTab: React.FC<{
  annotation: PdfAnnotation;
  singleSelection: boolean;
}> = ({ annotation, singleSelection }) => {
  const richTextReadOnly = isNativeRichTextReadOnly(annotation);
  const stampArtworkReadOnly = isImportedStampArtworkReadOnly(annotation);
  const boxArtworkReadOnly = isImportedBoxArtworkReadOnly(annotation);
  const isTransparentBg = readFillColor(annotation) === 'transparent';
  const currentOpacity = readAppearanceOpacity(annotation);
  const allAnnotations = useAnnotationStore(s => s.annotations);
  const selectedIds = useAnnotationStore(s => s.selectedAnnotationIds);
  const selection = useMemo(() => { const ids = new Set(selectedIds); return allAnnotations.filter(a => ids.has(a.id)); }, [allAnnotations, selectedIds]);
  const summary = useMemo(() => summarizeAppearance(selection), [selection]);
  const mixed = (field: AppearanceField) => summary.get(field)?.mixed === true;
  const mixedFields = getEditableAppearanceFields(annotation.type).filter(mixed);
  const { updateStyleForSelection } = useAnnotationStore(useShallow((state) => ({
    updateStyleForSelection: state.updateStyleForSelection,
  })));
  const pendingStyleEdit = React.useRef<Promise<boolean> | null>(null);

  const applyToSelection = (dataPatch: Record<string, unknown>) => {
    pendingStyleEdit.current = updateStyleForSelection(dataPatch);
  };

  const fields = getEditableAppearanceFields(annotation.type);
  const noteColor = annotation.type === 'comment' || annotation.type === 'sticky-note';
  const hasFill = fields.includes('backgroundColor');
  const hasStroke = fields.includes('borderColor');
  const hasBorderStyle = fields.includes('borderStyle');
  const hasBorderWidth = fields.includes('borderWidth');
  const hasOpacity = fields.includes('opacity');
  const allowsTransparentFill = hasFill && annotation.type !== 'highlight' && !noteColor;
  const isTextLike = fields.includes('textColor');
  const isLineLike = fields.includes('lineEndCap');
  const isCallout = annotation.type === 'callout';
  const defaultLineEndCap = annotation.type === 'arrow' ? 'arrow' : 'none';
  const canSaveDefaults = singleSelection && getAnnotationDefaultFields(annotation.type).length > 0 && !stampArtworkReadOnly && !boxArtworkReadOnly && !richTextReadOnly;

  return (
    <div className="p-4 space-y-4">
      {canSaveDefaults && <AnnotationDefaultControls key={annotation.id} annotation={annotation} pendingStyleEdit={pendingStyleEdit} />}
      <Section title="Appearance">
        {mixedFields.length > 0 && <p role="status" className="text-xs text-slate-500">Mixed properties: {mixedFields.join(', ')}. Changes apply to compatible selected objects.</p>}
        {stampArtworkReadOnly && <p className="text-xs text-amber-700 dark:text-amber-300">
          {annotation.data.nativeStampRotationReadOnly
            ? "This stamp's rotated artwork is preserved. Further rotation and copy are unavailable because its saved base appearance could not be verified."
            : annotation.data.hasCustomAppearance
            ? "This imported stamp's artwork is preserved. You can move, resize and rotate it; its colors and wording cannot yet be edited here."
            : "This imported stamp uses a viewer-provided appearance. You can move and resize it; its artwork cannot yet be edited or rotated here."}
        </p>}
        {boxArtworkReadOnly && <p className="text-xs text-amber-700 dark:text-amber-300">
          This shape's original artwork is preserved. Its appearance cannot be edited safely here.
        </p>}
        {annotation.type === 'redaction' && <p className="text-xs text-slate-500">Visual masks use a fixed appearance.</p>}
        <fieldset disabled={stampArtworkReadOnly || boxArtworkReadOnly} className="space-y-3 disabled:opacity-60">
        <div>
          {allowsTransparentFill && <div className="mb-2">
            <span className="block text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-1.5">
              Fill Mode
            </span>
            <div className="grid grid-cols-3 gap-1">
              <button
                type="button"
                title="Solid Fill"
                onClick={() =>
                  applyToSelection({
                    backgroundColor: isTransparentBg ? '#ffffff' : (annotation.data.backgroundColor ?? '#ffffff'),
                    opacity: 1,
                  })
                }
                className={`py-1 text-xs font-medium rounded border transition-colors ${
                  !isTransparentBg && currentOpacity >= 0.8
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200'
                }`}
              >
                Solid
              </button>
              <button
                type="button"
                title="Translucent Fill"
                onClick={() =>
                  applyToSelection({
                    backgroundColor: isTransparentBg ? '#ffffff' : (annotation.data.backgroundColor ?? '#ffffff'),
                    opacity: 0.5,
                  })
                }
                className={`py-1 text-xs font-medium rounded border transition-colors ${
                  !isTransparentBg && currentOpacity < 0.8
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200'
                }`}
              >
                Translucent
              </button>
              <button
                type="button"
                title="No Background Fill"
                onClick={() => applyToSelection({ backgroundColor: 'transparent' })}
                className={`py-1 text-xs font-medium rounded border transition-colors ${
                  isTransparentBg
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200'
                }`}
              >
                No BG
              </button>
            </div>
          </div>}
          <TwoColumnRow>
            {hasFill && <div>
              <LabeledColorInput
                label={noteColor ? 'Note Color' : annotation.type === 'highlight' ? 'Highlight Color' : 'Background'}
                mixed={mixed('backgroundColor')}
                value={readColor(readFillColor(annotation), noteColor ? '#fde047' : '#ffffff')}
                disabled={allowsTransparentFill && isTransparentBg}
                onChange={(value) => applyToSelection(noteColor ? { backgroundColor: value, borderColor: value } : { backgroundColor: value })}
              />
              {allowsTransparentFill && <label className="inline-flex items-center gap-1.5 mt-1.5 text-xs text-slate-600 dark:text-slate-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500 h-3.5 w-3.5 cursor-pointer"
                  checked={isTransparentBg}
                  onChange={(e) => {
                    applyToSelection({
                      backgroundColor: e.target.checked ? 'transparent' : '#ffffff',
                    });
                  }}
                />
                <span>No background</span>
              </label>}
            </div>}
            {hasStroke && <div>
              <LabeledColorInput
                label={hasFill ? 'Border' : 'Stroke Color'}
                mixed={mixed('borderColor')}
                value={readColor(readStrokeColor(annotation), '#60a5fa')}
                onChange={(value) => applyToSelection({ borderColor: value })}
              />
            </div>}
          </TwoColumnRow>
        </div>

        {hasBorderStyle && <div className="my-2">
          <span className="block text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-1">Border Style</span>
          <BorderStylePicker
            value={mixed('borderStyle') ? '' : typeof annotation.data.borderStyle === 'string' ? annotation.data.borderStyle : 'solid'}
            onChange={(val) => applyToSelection({ borderStyle: val })}
            allowNone={!isLineLike}
          />
        </div>}

        {hasBorderWidth && <LabeledNumberInput
          label="Border Width"
          mixed={mixed('borderWidth')}
          value={readStrokeWidth(annotation)}
          onChange={(value) => {
            const next = Number(value);
            if (!Number.isNaN(next)) applyToSelection({ borderWidth: next });
          }}
        />}

        {/* Opacity & Translucency */}
        {hasOpacity && <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between">
            <span className="block text-[10px] font-bold text-slate-500 uppercase tracking-widest">
              Opacity / Translucency
            </span>
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              {mixed('opacity') ? 'Mixed' : `${Math.round(currentOpacity * 100)}%`}
            </span>
          </div>
          <input
            type="range"
            min="0.05"
            max="1.0"
            step="0.05"
            value={currentOpacity}
            onChange={(e) => {
              const next = parseFloat(e.target.value);
              if (!Number.isNaN(next)) applyToSelection({ opacity: Math.round(next * 100) / 100 });
            }}
            className="w-full accent-blue-600 cursor-pointer"
          />
          <div className="flex items-center gap-1.5 pt-0.5">
            {[
              { label: 'Opaque (100%)', val: 1.0 },
              { label: 'Translucent (50%)', val: 0.5 },
              { label: 'Light (25%)', val: 0.25 },
            ].map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => applyToSelection({ opacity: preset.val })}
                className={`px-2 py-0.5 text-[10px] font-medium rounded border transition-colors ${
                  Math.abs(currentOpacity - preset.val) < 0.04
                    ? 'bg-blue-600 border-blue-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>}
        </fieldset>
      </Section>

      {isTextLike && (
        richTextReadOnly || stampArtworkReadOnly ? (
          <Section title="Typography">
            <p className="text-xs text-amber-700 dark:text-amber-300">
              Original rich-text typography is preserved. Text, position, rotation and comments can be edited; some appearance changes may be unavailable.
            </p>
          </Section>
        ) : (
        <Section title="Typography">
          <TwoColumnRow>
            <LabeledColorInput
              label="Text Color"
              mixed={mixed('textColor')}
              value={readColor(annotation.data.textColor, '#0f172a')}
              onChange={(value) => applyToSelection({ textColor: value })}
            />
            <LabeledNumberInput
              label="Font Size"
              mixed={mixed('fontSize')}
              value={typeof annotation.data.fontSize === 'number' ? annotation.data.fontSize : 12}
              onChange={(value) => {
                const next = Number(value);
                if (!Number.isNaN(next)) applyToSelection({ fontSize: next });
              }}
            />
          </TwoColumnRow>
            {fields.includes('fontFamily') && <LabeledSelect
              label="Font"
              mixed={mixed('fontFamily')}
              value={freeTextFace(annotation.data.fontFamily)}
              onChange={(value) => applyToSelection({ fontFamily: FREE_TEXT_FONTS[value as FreeTextFace].css })}
              options={Object.entries(FREE_TEXT_FONTS).map(([value, font]) => ({ value, label: font.label }))}
            />}
            {fields.includes('fontWeight') && <TwoColumnRow>
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={annotation.data.fontWeight === 'bold'} onChange={(event) => applyToSelection({ fontWeight: event.target.checked ? 'bold' : 'normal' })} />
                Bold
              </label>
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={annotation.data.fontStyle === 'italic'} onChange={(event) => applyToSelection({ fontStyle: event.target.checked ? 'italic' : 'normal' })} />
                Italic
              </label>
            </TwoColumnRow>}
            {fields.includes('textAlign') && <LabeledSelect
            label="Text Align"
            mixed={mixed('textAlign')}
            value={typeof annotation.data.textAlign === 'string' ? annotation.data.textAlign : 'left'}
            onChange={(value) => applyToSelection({ textAlign: value })}
            options={[
              { label: 'left', value: 'left' },
              { label: 'center', value: 'center' },
              { label: 'right', value: 'right' },
            ]}
            />}
            {fields.includes('autoSize') && <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={annotation.data.autoSize !== false}
              onChange={(event) => applyToSelection({ autoSize: event.target.checked })}
            />
            Auto-size text box
            </label>}
        </Section>
        )
      )}

      {isCallout && !isNativeRichCallout(annotation) && (
        <>
          <Section title="CAD Landing Shelf">
            <div className="space-y-3">
              <LabeledSelect
                label="Shelf Style"
                value={typeof annotation.data.shelfStyle === 'string' ? annotation.data.shelfStyle : 'underline'}
                onChange={(val) => applyToSelection({ shelfStyle: val })}
                options={[
                  { label: 'Underline (ASME CAD)', value: 'underline' },
                  { label: 'Midpoint Shelf', value: 'midpoint' },
                  { label: 'Direct / None', value: 'none' },
                ]}
              />
              {annotation.data.shelfStyle !== 'none' && (
                <LabeledNumberInput
                  label="Shelf Length (pt)"
                  value={typeof annotation.data.shelfLength === 'number' ? annotation.data.shelfLength : 16}
                  onChange={(val) => {
                    const next = Number(val);
                    if (!Number.isNaN(next)) applyToSelection({ shelfLength: Math.max(0, next) });
                  }}
                />
              )}
            </div>
          </Section>

          <Section title="Leaders">
            <CalloutLeadersSection
              annotation={annotation as PdfAnnotation & { type: 'callout' }}
              onUpdateLeaders={(newLeaders) => applyToSelection({ leaders: newLeaders })}
              onUpdateGlobalArrowhead={(arrowHead) => applyToSelection({ arrowHead })}
              onUpdateGlobalLeaderStyle={(leaderStyle) => applyToSelection({ leaderStyle })}
            />
          </Section>
        </>
      )}

      {isLineLike && (
        <Section title="Line Ends">
          <div className="space-y-3">
            <LineCapPicker
              label="Start"
              value={readLineCap(annotation.data.lineStartCap, 'none')}
              onChange={(v) => applyToSelection({ lineStartCap: v })}
            />
            <LineCapPicker
              label="End"
              value={readLineCap(annotation.data.lineEndCap, defaultLineEndCap)}
              onChange={(v) => applyToSelection({ lineEndCap: v })}
            />
          </div>
        </Section>
      )}

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={annotation.data.locked === true}
          onChange={(event) => applyToSelection({ locked: event.target.checked })}
        />
        Locked
      </label>

      {!stampArtworkReadOnly && !boxArtworkReadOnly && (hasFill || hasStroke) && <Section title="Quick Presets" defaultOpen={false}>
        {allowsTransparentFill && <div className="flex items-center gap-2 mb-2">
          <button
            type="button"
            className="w-full py-1 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            onClick={() => applyToSelection({ backgroundColor: 'transparent' })}
          >
            Clear background (transparent)
          </button>
        </div>}
        <div className="grid grid-cols-4 gap-2">
          {['#ef4444', '#f97316', '#f59e0b', '#eab308', '#84cc16', '#22c55e', '#10b981', '#14b8a6', '#06b6d4', '#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#a855f7', '#d946ef'].map((color) => (
            <button
              key={color}
              className="w-full aspect-square rounded-md border border-slate-200 dark:border-slate-800 transition-transform hover:scale-110"
              style={{ backgroundColor: color }}
              onClick={() => applyToSelection({
                ...(hasFill ? { backgroundColor: color } : {}),
                ...(hasStroke || noteColor ? { borderColor: color } : {}),
              })}
            />
          ))}
        </div>
      </Section>}
    </div>
  );
};

const MetadataTab: React.FC<{ annotation: PdfAnnotation }> = ({ annotation }) => (
  <div className="p-4 space-y-3">
    <SectionTitle title="Metadata" />
    <KeyValue label="ID" value={annotation.id} mono />
    <KeyValue label="Type" value={annotation.type} />
    <KeyValue label="Page" value={String(annotation.pageNumber)} />
    <KeyValue label="Created" value={new Date(annotation.createdAt).toLocaleString()} />
    <KeyValue label="Updated" value={new Date(annotation.updatedAt).toLocaleString()} />
  </div>
);

function isTextLike(type: AnnotationType): boolean {
  return (
    type === 'textbox' ||
    type === 'comment' ||
    type === 'stamp' ||
    type === 'callout' ||
    type === 'sticky-note'
  );
}

const SectionTitle: React.FC<{ title: string }> = ({ title }) => (
  <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
    {title}
  </div>
);

const TwoColumnRow: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="grid grid-cols-2 gap-3">{children}</div>
);

const baseInputClass =
  'w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500';

const LabeledInputShell: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="block space-y-1">
    <span className="text-xs font-medium text-slate-600 dark:text-slate-300">{label}</span>
    {children}
  </label>
);

const BORDER_STYLES = ['solid', 'dashed', 'dotted', 'none'] as const;
const BorderStylePicker: React.FC<{
  value: string; onChange: (v: string) => void; allowNone: boolean
}> = ({ value, onChange, allowNone }) => (
  <div className="flex bg-slate-100 dark:bg-slate-800 p-1 rounded-lg gap-1">
    {BORDER_STYLES.filter((style) => allowNone || style !== 'none').map(style => (
      <button
        key={style}
        title={style}
        onClick={() => onChange(style)}
        className={`flex-1 flex items-center justify-center py-1.5 rounded-md text-[10px] transition-all ${
          value === style
            ? 'bg-white dark:bg-slate-700 shadow-sm text-blue-600 font-semibold'
            : 'text-slate-400'
        }`}
      >
        {style === 'solid' && <Minus className="w-4 h-1" strokeWidth={3} />}
        {style === 'dashed' && <span style={{ borderTop: '2px dashed currentColor', width: 20 }} />}
        {style === 'dotted' && <span style={{ borderTop: '2px dotted currentColor', width: 20 }} />}
        {style === 'none' && <X className="w-3 h-3" />}
      </button>
    ))}
  </div>
);

type LineCap = 'none' | 'arrow' | 'circle' | 'square';
function readLineCap(value: unknown, fallback: LineCap): LineCap {
  if (value === 'none' || value === 'arrow' || value === 'circle' || value === 'square') {
    return value;
  }
  return fallback;
}
const CAP_LABELS: Record<LineCap, string> = {
  none: '—', arrow: '▶', circle: '●', square: '■'
};
const LineCapPicker: React.FC<{
  label: string; value: LineCap; onChange: (v: LineCap) => void
}> = ({ label, value, onChange }) => (
  <div className="flex flex-col gap-1">
    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">{label}</span>
    <div className="flex gap-1">
      {(Object.keys(CAP_LABELS) as LineCap[]).map(cap => (
        <button
          key={cap}
          onClick={() => onChange(cap)}
          className={`flex-1 py-1.5 rounded-lg text-sm border transition-all ${
            value === cap
              ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30 text-blue-600'
              : 'border-slate-200 dark:border-slate-700 text-slate-500'
          }`}
        >
          {CAP_LABELS[cap]}
        </button>
      ))}
    </div>
  </div>
);

const LabeledNumberInput: React.FC<{
  label: string;
  mixed?: boolean;
  value: number;
  onChange: (value: string) => void;
  disabled?: boolean;
}> = ({ label, value, onChange, disabled = false, mixed = false }) => (
  <LabeledInputShell label={label}>
    <input type="number" className={baseInputClass} value={mixed ? '' : value} placeholder={mixed ? 'Mixed' : undefined} disabled={disabled} onChange={(e) => { if (e.target.value !== '') onChange(e.target.value); }} />
  </LabeledInputShell>
);

const LabeledSelect: React.FC<{
  label: string;
  mixed?: boolean;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ label: string; value: string }>;
  disabled?: boolean;
}> = ({ label, value, onChange, options, disabled = false, mixed = false }) => (
  <LabeledInputShell label={label}>
    <select
      className={baseInputClass}
      value={mixed ? '' : value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    >
      {mixed && <option value="" disabled>Mixed</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  </LabeledInputShell>
);

interface CalloutLeadersSectionProps {
  annotation: PdfAnnotation & { type: 'callout' };
  onUpdateLeaders: (leaders: CalloutLeaderBranch[]) => void;
  onUpdateGlobalArrowhead: (arrowHead: string) => void;
  onUpdateGlobalLeaderStyle: (leaderStyle: string) => void;
}

const CalloutLeadersSection: React.FC<CalloutLeadersSectionProps> = ({
  annotation,
  onUpdateLeaders,
  onUpdateGlobalArrowhead,
  onUpdateGlobalLeaderStyle,
}) => {
  const currentLeaders: CalloutLeaderBranch[] = (annotation.data.leaders && annotation.data.leaders.length > 0)
    ? annotation.data.leaders
    : annotation.data.anchor
      ? [{
          id: 'primary',
          anchor: annotation.data.anchor,
          knee: annotation.data.knee,
          leaderStyle: (annotation.data.leaderStyle as CalloutLeaderBranch['leaderStyle']) ?? 'elbow',
          arrowHead: (annotation.data.arrowHead as CalloutLeaderBranch['arrowHead']) ?? 'open',
        }]
      : [];

  const handleAddLeader = () => {
    const newId = `leader-${Date.now()}`;
    const baseAnchor = currentLeaders[currentLeaders.length - 1]?.anchor ?? {
      x: annotation.rect.x - 40,
      y: annotation.rect.y + annotation.rect.height / 2,
    };
    const newLeader: CalloutLeaderBranch = {
      id: newId,
      anchor: { x: baseAnchor.x, y: baseAnchor.y + 40 },
      knee: null,
      leaderStyle: 'elbow',
      arrowHead: 'open',
    };
    onUpdateLeaders([...currentLeaders, newLeader]);
  };

  const handleRemoveLeader = (id: string) => {
    if (currentLeaders.length <= 1) return;
    const next = currentLeaders.filter((l) => l.id !== id);
    onUpdateLeaders(next);
  };

  const handleUpdateBranch = (id: string, patch: Partial<CalloutLeaderBranch>) => {
    const next = currentLeaders.map((l) => (l.id === id ? { ...l, ...patch } : l));
    onUpdateLeaders(next);
  };

  return (
    <div className="space-y-3" data-testid="callout-leaders-inspector">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
          Branches ({currentLeaders.length})
        </span>
        <button
          type="button"
          data-testid="callout-add-leader-btn"
          onClick={handleAddLeader}
          className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-blue-50 text-blue-600 dark:bg-blue-950/50 dark:text-blue-400 hover:bg-blue-100 transition-colors"
        >
          <Plus className="w-3 h-3" />
          <span>Add Leader</span>
        </button>
      </div>

      {currentLeaders.map((branch, index) => (
        <div
          key={branch.id}
          data-testid={`callout-leader-row-${branch.id}`}
          className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 space-y-2 text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-600 dark:text-slate-400">
              Leader {index + 1}
            </span>
            {currentLeaders.length > 1 && (
              <button
                type="button"
                data-testid={`callout-remove-leader-${branch.id}`}
                onClick={() => handleRemoveLeader(branch.id)}
                className="p-0.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded transition-colors"
                title="Remove leader"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <LabeledSelect
              label="Arrowhead"
              value={branch.arrowHead ?? 'open'}
              onChange={(val) => {
                handleUpdateBranch(branch.id, { arrowHead: val as CalloutLeaderBranch['arrowHead'] });
                if (index === 0) onUpdateGlobalArrowhead(val);
              }}
              options={[
                { label: 'Open', value: 'open' },
                { label: 'Filled', value: 'filled' },
                { label: 'Dot', value: 'circle' },
                { label: 'Square', value: 'square' },
                { label: 'Slash', value: 'slash' },
                { label: 'Diamond', value: 'diamond' },
                { label: 'None', value: 'none' },
              ]}
            />
            <LabeledSelect
              label="Style"
              value={branch.leaderStyle ?? 'elbow'}
              onChange={(val) => {
                handleUpdateBranch(branch.id, { leaderStyle: val as CalloutLeaderBranch['leaderStyle'] });
                if (index === 0) onUpdateGlobalLeaderStyle(val);
              }}
              options={[
                { label: 'Elbow', value: 'elbow' },
                { label: 'Straight', value: 'straight' },
              ]}
            />
          </div>
        </div>
      ))}
    </div>
  );
};

const LabeledTextarea: React.FC<{
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}> = ({ label, value, onChange, disabled = false }) => (
  <LabeledInputShell label={label}>
    <textarea
      className={`${baseInputClass} min-h-[90px] resize-y`}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  </LabeledInputShell>
);

const LabeledColorInput: React.FC<{
  label: string;
  mixed?: boolean;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}> = ({ label, value, onChange, disabled, mixed = false }) => {
  const safeColor = /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#ffffff';
  return (
    <LabeledInputShell label={label}>
      {mixed && <span className="block text-xs">Mixed — choose a new colour</span>}
      <input
        type="color"
        disabled={disabled}
        className="h-10 w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        value={safeColor}
        onChange={(e) => onChange(e.target.value)}
      />
    </LabeledInputShell>
  );
};

const KeyValue: React.FC<{ label: string; value: string; mono?: boolean }> = ({ label, value, mono = false }) => (
  <div className="space-y-1">
    <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</div>
    <div className={`rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-3 py-2 text-sm ${mono ? 'font-mono break-all' : ''}`}>
      {value}
    </div>
  </div>
);

function readColor(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}
