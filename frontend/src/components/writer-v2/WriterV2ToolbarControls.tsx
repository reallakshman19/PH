import type {EngineeringProjectArchive} from '@/core/engineering-v3/projectArchive';
import {noteV3ZipHandoff} from '@/core/engineering-v3/projectBackupState';
import { captureEngineeringData, engineeringDataStale, noteEngineeringProjectZipHandoff } from '@/core/engineering-workspace/store';
import { captureNtsJoins, ntsJoinsNeedGeometryRevision, ntsJoinsNeedSourceRevision } from '@/core/pipe-join/ntsJoinStore';
import { captureSchematicPages, noteSchematicProjectZipHandoff, schematicNeedsOriginalRevision } from '@/core/schematic/schematicProjectStore';
import { captureCadProjectEdits, cadProjectEditsNeedSourceRevision, noteCadProjectZipHandoff } from '@/core/cad-modeling/cadProjectEditsStore';
import { flushWriterEditorForSave } from '@/core/writer-v2/editor/flushWriterEditor';
import { enqueueDocumentOperation } from '@/core/commands/documentOperationQueue';
import { WriterDocxOrderDialog } from './WriterDocxOrderDialog';
import React from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { useWriterV2Store, type WriterV2Tool } from '@/core/writer-v2/writerV2Store';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { createOcrProjectPayloadFromStore, hydrateOcrStoreFromProjectPayload } from '@/core/ocr/ocrHydrationBridge';
import { recoverStoreOcrViewportsFromMatchingPdf } from '@/core/ocr/ocrViewportRecovery';
import { admitAndOpenPdfFile, firstAdmissionErrorMessage } from '@/core/admission/openPdf';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { buildCurrentFlattenedPdf, performEditablePdfSave } from '@/core/document/fileSaveWorkflow';
import { inspectPdfSignatureRisk } from '@/core/pdf-signatures/signatureRisk';
import { useToastStore } from '@/core/toast/store';
import { useEditorStore } from '@/core/editor/store';
import { exportCurrentWriterProject } from '@/core/writer-v2/export/exportCurrentWriterProject';
import { exportCurrentWriterDocx } from '@/core/writer-v2/export/exportCurrentWriterDocx';
import { exportLiveBlankWriterDocx } from '@/core/writer-v2/export/exportLiveBlankWriterDocx';
import { DOCX_MIME } from '@/core/writer-v2/export/docx';
import {
  commitStagedWriterProjectImport,
  revokeStagedWriterProjectImport,
  stageStandaloneWriterProject,
  type StandaloneWriterProjectOperation,
  type StagedWriterProjectImport,
} from '@/core/writer-v2/export/projectImportController';
import {
  downloadWriterBytes,
  safeDownloadBaseName,
} from '@/core/writer-v2/export/downloadWriterFile';
import { WriterKeyboardHandler } from './WriterKeyboardHandler';
import {
  Type, MessageSquareDot, Stamp, Tag, NotebookPen, Scan,
  FileDown, FileText, FolderArchive, FolderOpen,
  ListChecks, Table as TableIcon, MoreHorizontal, SlidersHorizontal,
} from 'lucide-react';
import { useIsMobile } from '@/hooks/useIsMobile';
import { WriterExportPreflightDialog } from './WriterExportPreflightDialog';
import { WriterTablePropertiesDock } from './WriterTablePropertiesDock';
import { openBlankDocumentDialog } from '@/core/document/blankDocumentTypes';
import { WriterBlankImageInsertButton } from './WriterBlankImageInsertButton';
import { WriterSelectionQuickActions } from './WriterSelectionQuickActions';

import {
  runWriterRichToolbarAction,
  type WriterRichToolbarActionId,
} from '@/core/writer-v2/writerRichToolbarActions';
import {
  runCurrentWriterExportPreflight,
  type WriterExportPreflightResult,
} from '@/core/writer-v2/export/writerExportPreflight';
import { fixRichContentClipIssues } from '@/core/writer-v2/export/writerPreflightFixes';
import { autosaveCurrentWriterDraft } from '@/core/writer-v2/persistence/writerAutosave';
import {
  downloadCurrentWriterCommentSummary,
  type WriterCommentSummaryFormat,
} from '@/core/writer-v2/export/writerCommentSummary';

// Tie the warning to the document and the exact committed Writer model it read.
function captureWriterReviewBasis(owner: DocumentMutationOwner) {
  const { currentDocumentFingerprint, documentMeta, elements, assetRecords, editingId } = useWriterV2Store.getState();
  return { owner, currentDocumentFingerprint, documentMeta, elements, assetRecords, editingId };
}

type WriterReviewBasis = ReturnType<typeof captureWriterReviewBasis>;

function writerReviewIsCurrent(basis: WriterReviewBasis) {
  const current = captureWriterReviewBasis(basis.owner);
  return isDocumentMutationOwnerCurrent(basis.owner)
    && current.currentDocumentFingerprint === basis.currentDocumentFingerprint
    && current.documentMeta === basis.documentMeta
    && current.elements === basis.elements
    && current.assetRecords === basis.assetRecords
    && current.editingId === basis.editingId;
}

const writerReviewStale = 'The document or Writer contents changed. Start the export again to review the current version.';

interface ResponsiveBtnProps {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  active?: boolean;
  disabled?: boolean;
  title: string;
  menu?: { expanded: boolean; id: string };
  onClick: React.MouseEventHandler<HTMLButtonElement>;
}

const ResponsiveBtn: React.FC<ResponsiveBtnProps> = ({
  icon: Icon,
  label,
  active,
  disabled,
  title,
  menu,
  onClick,
}) => {
  const isMobile = useIsMobile();
  return (
    <Tooltip content={title}>
      <Button
        variant={active ? 'secondary' : 'ghost'}
        size={isMobile ? 'icon' : 'sm'}
        onClick={onClick}
        disabled={disabled}
        title={title}
        aria-label={label}
        aria-haspopup={menu ? 'menu' : undefined}
        aria-expanded={menu?.expanded}
        aria-controls={menu?.expanded ? menu.id : undefined}
        className={isMobile ? 'h-8 w-8 min-w-[32px] md:h-8 md:w-8' : undefined}
      >
        {isMobile ? (
          <Icon className="w-[18px] h-[18px]" />
        ) : (
          <span className="flex items-center gap-1">
            <Icon className="w-3.5 h-3.5" />
            {label}
          </span>
        )}
      </Button>
    </Tooltip>
  );
};

export const WriterV2ToolbarControls: React.FC = () => {
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const mountedRef = React.useRef(true);
  const standaloneImportRef = React.useRef<{
    generation: number;
    controller: AbortController;
    staged: StagedWriterProjectImport | null;
  } | null>(null);
  const standaloneImportGenerationRef = React.useRef(0);
  const [moreMenuOpen, setMoreMenuOpen] = React.useState(false);
  const moreTriggerRef = React.useRef<HTMLDivElement>(null);
  const moreMenuRef = React.useRef<HTMLDivElement>(null);
  const moreMenuId = React.useId();
  const [moreMenuPosition, setMoreMenuPosition] = React.useState<React.CSSProperties>({});
  const closeMoreMenu = (restoreFocus = true) => {
    setMoreMenuOpen(false);
    if (restoreFocus) moreTriggerRef.current?.querySelector('button')?.focus({ preventScroll: true });
  };
  const [pendingPreflight, setPendingPreflight] = React.useState<{
    label: string;
    result: WriterExportPreflightResult;
    action: (basis: WriterReviewBasis) => Promise<void>;
    basis: WriterReviewBasis;
  } | null>(null);
  const preflightRunning = React.useRef(false);

  const activeWriterTool = useWriterV2Store((state) => state.activeWriterTool);
  const setActiveWriterTool = useWriterV2Store((state) => state.setActiveWriterTool);
  const documentMeta = useWriterV2Store((state) => state.documentMeta);
  const toolsHubOpen = useWriterV2Store((state) => state.toolsHubOpen);
  const toggleToolsHub = useWriterV2Store((state) => state.toggleToolsHub);
  const setActiveMode = useEditorStore((state) => state.setActiveMode);

  const workingBytes = useSessionStore((state) => state.workingBytes);
  const pageGraph = useSessionStore(state => state.pageGraph);
  const isEncryptedSource = useSessionStore(state => state.isEncryptedSource);
  const [docxOrderOpen, setDocxOrderOpen] = React.useState(false);
  const originalBytes = useSessionStore((state) => state.originalBytes);
  const fileName = useSessionStore((state) => state.fileName);
  const documentKey = useSessionStore((state) => state.documentKey);
  const beginExportOperation = useSessionStore((state) => state.beginExportOperation);
  const completeSaveOperation = useSessionStore((state) => state.completeSaveOperation);
  const failSaveOperation = useSessionStore((state) => state.failSaveOperation);

  const sourceBytes = workingBytes ?? originalBytes;
  const isBlankDocument = documentMeta?.mode === 'blankDocument';
  const hasWriterSurface = Boolean(sourceBytes) || isBlankDocument;
  const baseName = safeDownloadBaseName(fileName ?? documentMeta?.title);

  const canPlaceTable = isBlankDocument || Boolean(workingBytes && pageGraph && !isEncryptedSource);
  const activateWriterPlacementTool = (tool: WriterV2Tool) => {
    setActiveMode('write');
    setActiveWriterTool(tool);
  };

  const runWriterActionOrPlace = (
    tool: WriterV2Tool,
    actionId: WriterRichToolbarActionId,
    label: string,
  ) => {
    if (isBlankDocument) {
      activateWriterPlacementTool(tool);
      return;
    }

    void runRichToolbarAction(actionId, label);
  };

  const exportFlattenedPdf = async (basis: WriterReviewBasis) => {
    if (!sourceBytes && !isBlankDocument) {
      failSaveOperation('No PDF or blank Writer document is open for Writer PDF export.');
      return;
    }

    try {
      beginExportOperation('Exporting Writer PDF…');

      const { bytes } = await buildCurrentFlattenedPdf();
      if (!writerReviewIsCurrent(basis)) throw new Error(writerReviewStale);

      downloadWriterBytes(
        bytes,
        `${baseName}.writer-flattened.pdf`,
        'application/pdf',
      );

      completeSaveOperation('Writer PDF exported.');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failSaveOperation(message);
      useToastStore.getState().addToast({ type: 'error', title: 'Writer PDF not exported', message });
    }
  };

  const exportEditablePdf = async (basis: WriterReviewBasis) => {
    const { owner } = basis;
    if (!owner.session.workingBytes) {
      failSaveOperation('No PDF is open for editable Writer PDF export.');
      return;
    }
    const risk = await inspectPdfSignatureRisk(owner.session.workingBytes);
    if (!writerReviewIsCurrent(basis)) throw new Error(writerReviewStale);
    if (risk.status !== 'UNSIGNED') {
      const message = 'Use File → Recovery → Download editable copy to review the signature warning before exporting.';
      failSaveOperation(message);
      useToastStore.getState().addToast({ type: 'error', title: 'Editable PDF not exported', message });
      return;
    }
    await performEditablePdfSave(owner, useToastStore.getState().addToast, undefined, 'download-editable');
  };

  const openDocxOrder = async () => {
    const owner = captureDocumentMutationOwner();
    const fingerprint = useWriterV2Store.getState().currentDocumentFingerprint;
    try {
      await flushWriterEditorForSave();
      if (isDocumentMutationOwnerCurrent(owner) && useWriterV2Store.getState().currentDocumentFingerprint === fingerprint) {
        setDocxOrderOpen(true);
      }
    } catch (error) {
      failSaveOperation(error instanceof Error ? error.message : String(error));
    }
  };

  const exportDocx = async () => {
    const documentFingerprint = documentKey ?? documentMeta?.documentFingerprint;

    if (!documentFingerprint) {
      failSaveOperation('No document key is available for Writer DOCX export.');
      return;
    }

    try {
      const owner = captureDocumentMutationOwner();
      await flushWriterEditorForSave();
      const current = () => isDocumentMutationOwnerCurrent(owner)
        && useWriterV2Store.getState().currentDocumentFingerprint === documentFingerprint;
      if (!current()) throw new Error('The Writer document changed before DOCX export. Try again.');
      beginExportOperation('Exporting Writer V2 DOCX...');

      const result = isBlankDocument
        ? await exportLiveBlankWriterDocx({
            title: `${baseName} Writer V2`,
          })
        : await exportPdfBackedDocx(documentFingerprint, `${baseName} Writer V2`);

      if (!current()) throw new Error('The Writer document changed during DOCX export. Try again.');

      if (result.fatal) {
        const firstError = result.diagnostics.find(
          (diagnostic) => diagnostic.level === 'error',
        );

        failSaveOperation(
          firstError?.message ?? 'Writer DOCX export failed.',
        );
        return;
      }

      downloadWriterBytes(
        result.bytes,
        `${baseName}.writer.docx`,
        DOCX_MIME,
      );

      const warningCount = result.diagnostics.filter(
        (diagnostic) => diagnostic.level === 'warning',
      ).length;

      completeSaveOperation(
        warningCount > 0
          ? `Writer DOCX exported with ${warningCount} warning(s).`
          : 'Writer DOCX exported.',
      );
    } catch (error) {
      failSaveOperation(error instanceof Error ? error.message : String(error));
    }
  };

  const exportPdfBackedDocx = async (documentFingerprint: string, title: string) => {
    await autosaveCurrentWriterDraft(undefined, { force: true });

    return await exportCurrentWriterDocx({
      documentFingerprint,
      title,
    });
  };

  const exportProjectZip = async () => {
    if (!hasWriterSurface) {
      failSaveOperation('No PDF or blank Writer document is open for project export.');
      return;
    }

    try {
      const owner=captureDocumentMutationOwner();
      // Wait for a just-issued rich box creation before capturing its model.
      // Do not hold the queue while flushing the editor: flush itself can
      // publish a durable Writer operation.
      await enqueueDocumentOperation(()=>undefined);
      if(!isDocumentMutationOwnerCurrent(owner))throw new Error('The open PDF changed before project export.');
      await flushWriterEditorForSave();
      if(!isDocumentMutationOwnerCurrent(owner))throw new Error('The open PDF changed during Writer edit capture.');
      beginExportOperation('Exporting editable DocSpace project…');
      await autosaveCurrentWriterDraft(undefined, { force: true });

      const liveSession = useSessionStore.getState();
      const fingerprint = documentKey ?? documentMeta?.documentFingerprint;
      if (sourceBytes && (liveSession.documentKey !== fingerprint
        || (liveSession.workingBytes ?? liveSession.originalBytes) !== sourceBytes)) {
        throw new Error('The open PDF changed during project export. Save Project again.');
      }
      const ocrStore = useOcrStore.getState();
      const hasOcrData = Boolean(
        ocrStore.result || ocrStore.corrections.length || ocrStore.regions.length,
      );
      if (hasOcrData && ocrStore.documentFingerprint !== fingerprint) {
        throw new Error('OCR state belongs to another document; project export was not completed.');
      }
      const ocrProject = hasOcrData && fingerprint
        ? createOcrProjectPayloadFromStore({ documentFingerprint: fingerprint, store: ocrStore })
        : null;

      const zipGeneration = getDocumentSessionGeneration();
      const cadPathEdits = captureCadProjectEdits(sourceBytes);
      const cadEditsOmitted = cadProjectEditsNeedSourceRevision(sourceBytes);
      const schematicPages = captureSchematicPages(sourceBytes);
      const engineering = captureEngineeringData(sourceBytes);
      const engineeringOmitted = engineeringDataStale(sourceBytes);
      const schematicOmitted = schematicNeedsOriginalRevision(sourceBytes);
      const ntsJoins = captureNtsJoins(sourceBytes);
      const ntsJoinsOmitted = ntsJoinsNeedSourceRevision(sourceBytes) || ntsJoinsNeedGeometryRevision(sourceBytes);
      let canvasV3Packed:EngineeringProjectArchive|undefined;
      const bytes = await exportCurrentWriterProject({
        originalPdfBytes: sourceBytes,
        documentFingerprint: fingerprint,
        sourceRevisionId: liveSession.activeRevisionId ?? fingerprint,
        ocrProject,
        ...(cadPathEdits?.length ? { cadPathEdits } : {}),
        ...(schematicPages?.length ? { schematicPages } : {}),
        ...(engineering ? { engineering } : {}),
        ...(ntsJoins?.length ? { ntsJoins } : {}),
        // The project-ZIP worker path is not yet certified in static browser
        // builds. Use the deterministic main-thread exporter for editable
        // recovery until worker correctness and timeout fallback are proven.
        useWorker: false,
        onRecoveryCompanion: companion => downloadWriterBytes(companion.bytes, `${baseName}-${companion.fileName}`, companion.mimeType),
        onCanvasV3Packed: archive=>{canvasV3Packed=archive;},
      });

      downloadWriterBytes(
        bytes,
        `${baseName}.pdfhub.zip`,
        'application/zip',
      );

      if(canvasV3Packed)noteV3ZipHandoff(canvasV3Packed);
      if (!cadEditsOmitted) noteCadProjectZipHandoff(zipGeneration, sourceBytes, cadPathEdits);
      if (!schematicOmitted) noteSchematicProjectZipHandoff(zipGeneration, sourceBytes, schematicPages);
      if (!engineeringOmitted) noteEngineeringProjectZipHandoff(zipGeneration, sourceBytes, engineering);

      const omitted = [cadEditsOmitted ? 'CAD path edits' : '', schematicOmitted ? 'schematic review' : '', engineeringOmitted ? 'Canvas/MTO data' : '', ntsJoinsOmitted ? 'NTS joins' : ''].filter(Boolean).join(' and ');
      if (omitted) useToastStore.getState().addToast({
        type: 'info', title: 'Project saved with warning',
        message: `${omitted} not included because the PDF revision or Canvas geometry changed. The old data was not applied to the changed drawing.`,
        duration: 12000,
      });
      const included = [cadPathEdits?.length ? 'CAD path edits' : '', schematicPages?.length ? 'schematic review' : '', engineering ? 'Canvas/MTO data' : '', ntsJoins?.length ? 'NTS joins' : ''].filter(Boolean).join(' and ');
      completeSaveOperation(omitted
        ? `Editable DocSpace project exported with warning: not included from an earlier PDF or Canvas revision: ${omitted}.`
        : included ? `Editable DocSpace project exported with ${included}.` : 'Editable DocSpace project exported.');
    } catch (error) {
      failSaveOperation(error instanceof Error ? error.message : String(error));
    }
  };

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const active = standaloneImportRef.current;
      active?.controller.abort('Writer toolbar unmounted.');
      if (active?.staged) revokeStagedWriterProjectImport(active.staged);
      standaloneImportRef.current = null;
    };
  }, []);

  React.useLayoutEffect(() => {
    if (!moreMenuOpen) return;
    const reposition = () => {
      const trigger = moreTriggerRef.current?.getBoundingClientRect();
      const menu = moreMenuRef.current;
      if (!trigger || !menu) return;
      const margin = 8;
      const gap = 4;
      const width = Math.max(0, Math.min(224, window.innerWidth - margin * 2));
      const below = Math.max(0, window.innerHeight - trigger.bottom - margin - gap);
      const above = Math.max(0, trigger.top - margin - gap);
      const placeAbove = below < menu.scrollHeight && above > below;
      const maxHeight = placeAbove ? above : below;
      setMoreMenuPosition({
        width,
        maxHeight,
        left: Math.max(margin, Math.min(trigger.right - width, window.innerWidth - width - margin)),
        top: placeAbove ? Math.max(margin, trigger.top - Math.min(menu.scrollHeight, maxHeight) - gap) : trigger.bottom + gap,
      });
    };
    reposition();
    moreMenuRef.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [moreMenuOpen]);

  React.useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (!moreTriggerRef.current?.contains(event.target) && !moreMenuRef.current?.contains(event.target)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [moreMenuOpen]);

  const handleMoreMenuKey = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      event.stopPropagation();
      closeMoreMenu();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(moreMenuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? []);
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : current < 0 ? (event.key === 'ArrowDown' ? 0 : items.length - 1)
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  const importProjectFile = async (file: File) => {
    beginExportOperation('Opening editable Writer project…');
    const isPdf = /\.pdf$/i.test(file.name);

    if (isPdf) {
      try {
        const result = await admitAndOpenPdfFile(file, 'WORKSPACE_PICKER', { recoverEditableWriter: true });
        if (result.outcome === 'ACCEPTED') {
          if (!useSessionStore.getState().writerRecoveryBlocked) completeSaveOperation('PDF opened.');
        } else if (result.outcome !== 'CANCELLED') {
          failSaveOperation(firstAdmissionErrorMessage(result) ?? 'PDF could not be opened.');
        }
      } catch (error) {
        failSaveOperation(error instanceof Error ? error.message : String(error));
      } finally {
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
      return;
    }

    const previous = standaloneImportRef.current;
    previous?.controller.abort('Superseded by a newer standalone Writer project import.');
    if (previous?.staged) revokeStagedWriterProjectImport(previous.staged);

    const generation = standaloneImportGenerationRef.current + 1;
    standaloneImportGenerationRef.current = generation;
    const controller = new AbortController();
    standaloneImportRef.current = { generation, controller, staged: null };

    const operation: StandaloneWriterProjectOperation = {
      operationId: `writer-project-${generation}`,
      generation,
      signal: controller.signal,
      isMounted: () => mountedRef.current,
      isCurrent: () =>
        mountedRef.current &&
        standaloneImportRef.current?.generation === generation &&
        !controller.signal.aborted,
    };

    try {
      const staged = await stageStandaloneWriterProject(file, operation);
      if (!operation.isCurrent()) {
        revokeStagedWriterProjectImport(staged);
        return;
      }
      if (standaloneImportRef.current?.generation === generation) {
        standaloneImportRef.current.staged = staged;
      }
      let ocrSourceMatched = true;
      const imported = await commitStagedWriterProjectImport(staged, operation, {
        prepareOcrRestore: (payload, documentFingerprint) => {
          const previousOcrState = useOcrStore.getState();
          return {
            apply: () => {
              const result = hydrateOcrStoreFromProjectPayload({
                payload,
                expectedDocumentFingerprint: documentFingerprint,
              });
              if (!result.restored) {
                throw new Error('Writer project OCR payload could not be restored.');
              }
              ocrSourceMatched = result.sourceFingerprintMatched;
            },
            rollback: () => useOcrStore.setState(previousOcrState, true),
          };
        },
      });
      if (!operation.isCurrent()) return;
      if (ocrSourceMatched && imported.documentMeta?.mode !== 'blankDocument' && imported.originalPdfBytes.byteLength > 0) {
        void recoverStoreOcrViewportsFromMatchingPdf({
          expectedDocumentFingerprint: imported.documentFingerprint,
          pdfBytes: imported.originalPdfBytes,
        });
      }
      completeSaveOperation(
        imported.documentMeta?.mode === 'blankDocument'
          ? 'Blank Writer project imported.'
          : 'Editable Writer project imported.',
      );
    } catch (error) {
      if (operation.isCurrent()) {
        failSaveOperation(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (standaloneImportRef.current?.generation === generation) {
        standaloneImportRef.current = null;
      }
      controller.abort('Standalone Writer project import completed.');
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const runRichToolbarAction = async (
    actionId: WriterRichToolbarActionId,
    label: string,
  ) => {
    try {
      beginExportOperation(`${label}...`);
      const result = await runWriterRichToolbarAction(actionId);

      if (result.changed) {
        completeSaveOperation(result.message);
      } else {
        failSaveOperation(result.message);
      }
    } catch (error) {
      failSaveOperation(error instanceof Error ? error.message : String(error));
    }
  };

  const notifyWriterExportFailure = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    failSaveOperation(message);
    useToastStore.getState().addToast({ type: 'error', title: 'Writer export not completed', message });
  };

  const runWithWriterPreflight = async (
    label: string,
    action: (basis: WriterReviewBasis) => Promise<void>,
  ) => {
    if (preflightRunning.current) return;
    preflightRunning.current = true;
    setPendingPreflight(null);
    try {
      const owner = captureDocumentMutationOwner();
      // A pending creation may mount a live editor. Never hold the operation
      // queue while flushing, because the editor publishes into this queue.
      await enqueueDocumentOperation(() => undefined);
      if (!isDocumentMutationOwnerCurrent(owner)) throw new Error(writerReviewStale);
      await flushWriterEditorForSave();
      await enqueueDocumentOperation(() => undefined);
      if (!isDocumentMutationOwnerCurrent(owner)) throw new Error(writerReviewStale);

      const basis = captureWriterReviewBasis(owner);
      const result = await runCurrentWriterExportPreflight();
      if (!writerReviewIsCurrent(basis)) throw new Error(writerReviewStale);
      if (result.hasErrors || result.hasWarnings) {
        setPendingPreflight({ label, result, action, basis });
      } else {
        await action(basis);
      }
    } catch (error) {
      notifyWriterExportFailure(error);
    } finally {
      preflightRunning.current = false;
    }
  };

  const continuePendingExport = async () => {
    if (!pendingPreflight || preflightRunning.current) return;
    const { basis, action } = pendingPreflight;
    preflightRunning.current = true;
    setPendingPreflight(null);
    try {
      await enqueueDocumentOperation(() => undefined);
      if (!writerReviewIsCurrent(basis)) throw new Error(writerReviewStale);
      await action(basis);
    } catch (error) {
      notifyWriterExportFailure(error);
    } finally {
      preflightRunning.current = false;
    }
  };

  const fixPendingRichContentClipping = async () => {
    if (!pendingPreflight || preflightRunning.current) return;
    const { basis } = pendingPreflight;
    preflightRunning.current = true;
    try {
      await enqueueDocumentOperation(() => undefined);
      if (!writerReviewIsCurrent(basis)) {
        setPendingPreflight(null);
        throw new Error(writerReviewStale);
      }
      beginExportOperation('Fitting clipped Writer rich boxes...');
      const fix = await fixRichContentClipIssues(pendingPreflight.result);
      if (!isDocumentMutationOwnerCurrent(basis.owner)) {
        setPendingPreflight(null);
        throw new Error(writerReviewStale);
      }
      const updated = captureWriterReviewBasis(basis.owner);
      const refreshed = await runCurrentWriterExportPreflight();
      if (!writerReviewIsCurrent(updated)) {
        setPendingPreflight(null);
        throw new Error(writerReviewStale);
      }
      // If the user dismissed the dialog while the fix ran, do not reopen it.
      setPendingPreflight(current => current === pendingPreflight ? { ...current, result: refreshed, basis: updated } : current);
      if (fix.changed) {
        completeSaveOperation(fix.message);
      } else {
        failSaveOperation(fix.message);
      }
    } catch (error) {
      notifyWriterExportFailure(error);
    } finally {
      preflightRunning.current = false;
    }
  };

  const exportCommentSummary = (format: WriterCommentSummaryFormat) => {
    const result = downloadCurrentWriterCommentSummary(format);

    if (result.changed) {
      completeSaveOperation(result.message);
    } else {
      failSaveOperation(result.message);
    }
  };

  return (
    <div
      className="flex items-center gap-1"
      aria-label="Writer V2 toolbar controls"
      data-writer-v2-toolbar="true"
    >
      <WriterKeyboardHandler />
      <ResponsiveBtn
        icon={FileText}
        label="Blank Doc"
        active={isBlankDocument}
        onClick={(event) => openBlankDocumentDialog('writer', event.currentTarget)}
        title="Create a blank Writer document without a PDF background"
      />
      <ResponsiveBtn
        icon={Type}
        label="Writer Box"
        disabled={!hasWriterSurface}
        active={isBlankDocument && activeWriterTool === 'richTextBox'}
        onClick={() => runWriterActionOrPlace('richTextBox', 'mainRichBox', 'Opening Writer rich box')}
        title={isBlankDocument ? 'Place a rich text box on the blank page' : 'Create or open the main Writer rich authoring box'}
      />
      <ResponsiveBtn
        icon={MessageSquareDot}
        label="Callout"
        disabled={!hasWriterSurface}
        active={isBlankDocument && activeWriterTool === 'textCallout'}
        onClick={() => runWriterActionOrPlace('textCallout', 'calloutSnippet', 'Inserting Writer callout')}
        title={isBlankDocument ? 'Place a callout on the blank page' : 'Insert a callout snippet inside the active Writer rich box'}
      />
      <ResponsiveBtn
        icon={Stamp}
        label="Stamp"
        disabled={!hasWriterSurface}
        active={isBlankDocument && activeWriterTool === 'textStamp'}
        onClick={() => runWriterActionOrPlace('textStamp', 'stampSnippet', 'Inserting Writer stamp')}
        title={isBlankDocument ? 'Place a stamp on the blank page' : 'Insert a stamp snippet inside the active Writer rich box'}
      />
      <ResponsiveBtn
        icon={Tag}
        label="Review"
        disabled={!hasWriterSurface}
        active={isBlankDocument && activeWriterTool === 'reviewLabel'}
        onClick={() => runWriterActionOrPlace('reviewLabel', 'reviewSnippet', 'Inserting Writer review')}
        title={isBlankDocument ? 'Place a review label on the blank page' : 'Insert a review snippet inside the active Writer rich box'}
      />
      <ResponsiveBtn
        icon={NotebookPen}
        label="Note"
        disabled={!hasWriterSurface}
        active={isBlankDocument && activeWriterTool === 'richNote'}
        onClick={() => runWriterActionOrPlace('richNote', 'noteSnippet', 'Inserting Writer note')}
        title={isBlankDocument ? 'Place a rich note on the blank page' : 'Insert a note snippet inside the active Writer rich box'}
      />
      <ResponsiveBtn
        icon={TableIcon}
        label="Table"
        disabled={!canPlaceTable}
        active={activeWriterTool === 'tableBox'}
        onClick={() => activateWriterPlacementTool('tableBox')}
        title={isBlankDocument ? 'Place a table on the blank page' : 'Place a Writer table over the PDF; existing PDF content stays unchanged'}
      />
      <WriterBlankImageInsertButton disabled={!isBlankDocument} />
      <WriterSelectionQuickActions />

      <ResponsiveBtn
        icon={Scan}
        label="Copy Region"
        disabled={isBlankDocument}
        active={activeWriterTool === 'selectBoxCopy'}
        onClick={() => setActiveWriterTool(activeWriterTool === 'selectBoxCopy' ? 'select' : 'selectBoxCopy')}
        title="Select Box Copy: copy text, formatted text, tables, or image from a rectangle"
      />
      <ResponsiveBtn
        icon={FileText}
        label="DOCX"
        disabled={!hasWriterSurface}
        onClick={() => {
          void runWithWriterPreflight('Writer DOCX', exportDocx);
        }}
        title="Export Writer V2 authored layer as Word DOCX"
      />
      <ResponsiveBtn
        icon={ListChecks}
        label="DOCX order"
        disabled={!hasWriterSurface}
        onClick={() => void openDocxOrder()}
        title="Review Word reading order and manual page breaks"
      />
      {docxOrderOpen && <WriterDocxOrderDialog key={documentKey ?? documentMeta?.documentFingerprint} onClose={() => setDocxOrderOpen(false)} />}
      <ResponsiveBtn
        icon={FileDown}
        label="Flatten"
        disabled={!sourceBytes && !isBlankDocument}
        onClick={() => {
          void runWithWriterPreflight('Flattened PDF', exportFlattenedPdf);
        }}
        title="Export Writer PDF (view-only, smaller)"
      />
      <ResponsiveBtn
        icon={FolderArchive}
        label="Save Project"
        disabled={!hasWriterSurface}
        onClick={() => {
          // Editable recovery ZIPs preserve empty, clipped and hidden objects.
          // Visual export preflight belongs to rendered output, not project backup.
          void exportProjectZip();
        }}
        title="Export editable DocSpace project (ZIP)"
      />
      <ResponsiveBtn
        icon={SlidersHorizontal}
        label="Tools"
        active={toolsHubOpen}
        onClick={toggleToolsHub}
        title="Toggle Writer Objects, Templates, and Search Hub"
      />
      <div ref={moreTriggerRef}>
        <ResponsiveBtn
          icon={MoreHorizontal}
          label="More"
          active={moreMenuOpen}
          menu={{ expanded: moreMenuOpen, id: moreMenuId }}
          onClick={() => setMoreMenuOpen((prev) => !prev)}
          title="More Writer exports, comments, and project import"
        />
        {moreMenuOpen && createPortal(
          <div
            id={moreMenuId}
            ref={moreMenuRef}
            role="menu"
            aria-label="More Writer tools and exports"
            onKeyDown={handleMoreMenuKey}
            className="fixed z-[10000] overflow-y-auto rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1"
            style={moreMenuPosition}
          >
            <button
              type="button"
              role="menuitem"
              disabled={!sourceBytes}
              onClick={() => {
                closeMoreMenu();
                void runWithWriterPreflight('Editable PDF', exportEditablePdf);
              }}
              className="w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
              title="Save as editable .pdf - flattened for viewing, re-openable for editing in DocSpace"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Editable PDF</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                closeMoreMenu();
                fileInputRef.current?.click();
              }}
              className="w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Open an editable PDF or project ZIP"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Open Project</span>
            </button>
            <div className="my-1 border-t border-slate-200 dark:border-slate-800" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                closeMoreMenu();
                exportCommentSummary('csv');
              }}
              className="w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <ListChecks className="w-3.5 h-3.5" />
              <span>Comments CSV</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                closeMoreMenu();
                exportCommentSummary('markdown');
              }}
              className="w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <ListChecks className="w-3.5 h-3.5" />
              <span>Comments MD</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                closeMoreMenu();
                exportCommentSummary('json');
              }}
              className="w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <ListChecks className="w-3.5 h-3.5" />
              <span>Comments JSON</span>
            </button>
          </div>,
          document.body,
        )}
      </div>

      <input
        ref={fileInputRef}
        aria-label="Import editable Writer project or PDF"
        type="file"
        accept=".pdf,application/pdf,.pdfhub.zip,.zip,application/zip"
        style={{ display: 'none' }}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];

          if (file) {
            void importProjectFile(file);
          }
        }}
      />

      {pendingPreflight ? (
        <WriterExportPreflightDialog
          result={pendingPreflight.result}
          exportLabel={pendingPreflight.label}
          onCancel={() => setPendingPreflight(null)}
          onFixRichContentClipping={fixPendingRichContentClipping}
          onContinue={() => void continuePendingExport()}
        />
      ) : null}
      <WriterTablePropertiesDock />
    </div>
  );
};
