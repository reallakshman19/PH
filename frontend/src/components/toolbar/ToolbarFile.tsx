import {requestPdfToWord} from '@/core/ocr/pdfToWordRequest';
import {useOcrWordOptions,chooseWordLayout} from '@/core/ocr/export/downloadOcrDocx';
import {useIsMobile} from '@/hooks/useIsMobile';
import { cleanupNativeAssets } from '@/core/document/cleanupNativeAssets';
import { requestRecoveryImport } from '@/core/document/recoveryImportRequest';
import React from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/Button';
import { FolderOpen, Save, Download, FileOutput, ShieldCheck, Printer, FilePlus2, LifeBuoy, FileText } from 'lucide-react';
import { Tooltip } from '@/components/ui/Tooltip';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { pdfSaveWriteAccessMessage, requestPdfSaveWriteAccess } from '@/adapters/file/pdfSavePermission';
import {
  admitAndOpenPdfFile,
  firstAdmissionErrorMessage,
} from '@/core/admission/openPdf';
import { openWithPasswordRetry } from '@/core/pdf/passwordPromptBridge';
import {
  buildCurrentFlattenedPdf,
  downloadCurrentAnnotationRecovery,
  performEditablePdfSave,
} from '@/core/document/fileSaveWorkflow';
import { useSessionStore } from '@/core/session/store';
import { useAnnotationStore } from '@/core/annotations/store';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent, isDocumentSessionOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { error as logError, warn } from '@/core/logger/service';
import { useToastStore } from '@/core/toast/store';
import { useShallow } from 'zustand/react/shallow';
import { inspectPdfSignatureRisk, type PdfSignatureRiskStatus } from '@/core/pdf-signatures/signatureRisk';
import { SignedPdfRewriteWarningDialog } from './SignedPdfRewriteWarningDialog';
import { PdfAExportDialog } from '@/components/dialogs/PdfAExportDialog';
import { openBlankDocumentDialog } from '@/core/document/blankDocumentTypes';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { safeDownloadBaseName } from '@/core/writer-v2/export/downloadWriterFile';

/** Portaled so the scrollable File ribbon never clips its last two controls. */
const FileToolbarPopup: React.FC<{
  anchor: HTMLButtonElement;
  id: string;
  label: string;
  dismiss: () => void;
  children: React.ReactNode;
}> = ({ anchor, id, label, dismiss, children }) => {
  const popup = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const place = () => {
      const node = popup.current;
      if (!node) return;
      const bounds = anchor.getBoundingClientRect();
      const maxWidth = Math.min(288, window.innerWidth - 16);
      const below = window.innerHeight - bounds.bottom - 12;
      const above = bounds.top - 12;
      const useBelow = below >= 180 || below >= above;
      node.style.width = `${maxWidth}px`;
      node.style.maxHeight = `${Math.max(48, useBelow ? below : above)}px`;
      node.style.left = `${Math.max(8, Math.min(bounds.right - maxWidth, window.innerWidth - maxWidth - 8))}px`;
      node.style.top = useBelow ? `${bounds.bottom + 4}px` : 'auto';
      node.style.bottom = useBelow ? 'auto' : `${window.innerHeight - bounds.top + 4}px`;
    };
    place();
    const node = popup.current;
    node?.querySelector<HTMLElement>('button:not(:disabled), select:not(:disabled)')?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.contains(event.target) && !node?.contains(event.target)) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      anchor.focus();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor, dismiss]);
  return createPortal(
    <div ref={popup} id={id} role="dialog" aria-label={label}
      className="fixed z-[80] grid gap-1 overflow-auto rounded-md border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
      {children}
    </div>,
    document.body,
  );
};

const filePopupRow = 'h-auto min-h-8 w-full justify-start whitespace-normal py-1.5 text-left';

export const ToolbarFile: React.FC = () => {
  const isMobile=useIsMobile();
  const [signatureWarning, setSignatureWarning] = React.useState<{
    status: Extract<PdfSignatureRiskStatus, 'SIGNED' | 'UNKNOWN'>;
    signatureCount: number;
    owner: DocumentMutationOwner;
    delivery: 'save' | 'download-editable';
  } | null>(null);
  const [pdfADialogOpen, setPdfADialogOpen] = React.useState(false);
  const savePreflightSequence = React.useRef(0);
  const recoveryId = React.useId();
  const moreId = React.useId();
  const [popup, setPopup] = React.useState<{ kind: 'recovery' | 'more'; anchor: HTMLButtonElement } | null>(null);
  const dismissPopup = React.useCallback(() => setPopup(null), []);
  const finishPopupAction = () => {
    dismissPopup();
    popup?.anchor.focus();
  };
  const togglePopup = (kind: 'recovery' | 'more', anchor: HTMLButtonElement) => {
    setPopup(current => current?.kind === kind ? null : { kind, anchor });
  };
  const historyJournalId=useSessionStore(state=>state.historyJournalId);
  const [historyArchives,setHistoryArchives]=React.useState<import('@/core/document-history/journal/recoveryExecutor').ArchivedHistoryVersion[]>([]);
  const [historyArchiveName,setHistoryArchiveName]=React.useState('');
  const [historyArchiveJournal,setHistoryArchiveJournal]=React.useState<string|null>(null);
  const browseHistoryArchives=async()=>{
    const owner=captureDocumentMutationOwner();
    try{
      const {listArchivedHistoryForCurrentDocument}=await import('@/core/document-history/journal/recoveryExecutor');
      const versions=await listArchivedHistoryForCurrentDocument();
      if(!isDocumentMutationOwnerCurrent(owner))return;
      setHistoryArchives(versions);setHistoryArchiveName(versions[0]?.name??'');setHistoryArchiveJournal(owner.session.historyJournalId);
      if(!versions.length)addToast({type:'info',title:'History recovery',message:'No archived history versions found for this document.'});
    }catch(cause){addToast({type:'info',title:'History recovery unavailable',message:String(cause)});}
  };
  const restoreHistoryArchive=async()=>{
    if(historyArchiveJournal!==historyJournalId||!historyArchiveName)return;
    try{
      const {restoreArchivedHistoryForCurrentDocument}=await import('@/core/document-history/journal/recoveryExecutor');
      await restoreArchivedHistoryForCurrentDocument(historyArchiveName);
      setHistoryArchives([]);setHistoryArchiveName('');setHistoryArchiveJournal(null);
      addToast({type:'info',title:'History archive restored',message:'Opened a separate recovery branch. Previous version retained. Original native deletion claims were not replayed.'});
    }catch(cause){addToast({type:'info',title:'History archive retained',message:String(cause)});}
  };
  const {
    workingBytes,
    documentKey,
    fileName,
    isDirty,
    recordSaveExportAction,
    beginExportOperation,
    completeSaveOperation,
    failSaveOperation,
  } = useSessionStore(useShallow((state) => ({
    workingBytes: state.workingBytes,
    documentKey: state.documentKey,
    fileName: state.fileName,
    isDirty: state.isDirty,
    recordSaveExportAction: state.recordSaveExportAction,
    beginExportOperation: state.beginExportOperation,
    completeSaveOperation: state.completeSaveOperation,
    failSaveOperation: state.failSaveOperation,
  })));

  const blankWriterMeta = useWriterV2Store((state) =>
    state.documentMeta?.mode === 'blankDocument' ? state.documentMeta : null,
  );
  const isBlankWriterDocument = Boolean(blankWriterMeta);
  const addToast = useToastStore((state) => state.addToast);

  const recoveryIncomplete = useAnnotationStore(state => state.nativeIntegrity.status === 'INCOMPLETE' || state.nativeIntegrity.status === 'FAILED');
  const canPrint = Boolean(workingBytes) || isBlankWriterDocument;

  const handleOpen = async () => {
    try {
      const [picked] = await FileAdapter.pickPdfFileSources(false);
      if (!picked) {
        return;
      }
      const { result, cancelledByPasswordPrompt } = await openWithPasswordRetry(
        (password) => admitAndOpenPdfFile(picked.file, 'TOOLBAR_PICKER', {
          recoverEditableWriter: true,
          saveHandle: picked.handle ?? null,
          ...(password !== undefined ? { password } : {}),
        }),
        picked.file.name,
      );
      if (result.outcome !== 'ACCEPTED' && result.outcome !== 'CANCELLED' && !cancelledByPasswordPrompt) {
        addToast({
          type: 'error',
          title: 'Unable to Open PDF',
          message: firstAdmissionErrorMessage(result) ?? 'The selected file was not accepted.',
        });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      logError('session', 'Failed to select PDF from picker', { error: String(err) });
      addToast({
        type: 'error',
        title: 'Unable to Open PDF',
        message: 'The file picker could not open the selected PDF.',
      });
    }
  };
  const handlePrint = () => {
    document.dispatchEvent(new CustomEvent('pdf-hub:print', { bubbles: true }));
  };

  const handleWriterProjectSave = async () => {
    try {
      beginExportOperation('Preparing an editable Writer project…');
      const { downloadBlankWriterProject } = await import('@/core/writer-v2/export/downloadBlankWriterProject');
      const name = await downloadBlankWriterProject();
      const message = `Download started for ${name}. Use Write → Open Project to edit it again.`;
      completeSaveOperation(message);
      addToast({ type: 'info', title: 'Writer Project Download Started', message });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not download the Writer project.';
      failSaveOperation(message);
      addToast({ type: 'error', title: 'Writer Project Download Failed', message });
    }
  };

  const handleSave = async (delivery: 'save' | 'download-editable' = 'save') => {
    const owner = captureDocumentMutationOwner();
    const currentWorkingBytes = owner.session.workingBytes;
    if (!currentWorkingBytes || !owner.session.fileName) {
      return;
    }
    const sequence = ++savePreflightSequence.current;
    const isCurrent = () => sequence === savePreflightSequence.current && isDocumentMutationOwnerCurrent(owner);
    if (owner.session.isEncryptedSource) {
      await performEditablePdfSave(owner, addToast, undefined, delivery);
      return;
    }
    if (delivery === 'save' && owner.session.saveHandle) {
      const access = await requestPdfSaveWriteAccess(owner.session.saveHandle);
      if (!isCurrent()) return;
      if (access !== 'ready') {
        addToast({ type: 'info', title: 'Using separate copy', message: pdfSaveWriteAccessMessage(access) });
        delivery = 'download-editable';
      }
    }
    const risk = await inspectPdfSignatureRisk(currentWorkingBytes);
    if (!isCurrent()) return;
    if (risk.status === 'SIGNED' || risk.status === 'UNKNOWN') {
      if (risk.status === 'UNKNOWN') {
        warn('session', 'Unable to determine PDF signature state before Save', {
          reason: risk.reason,
          fileName,
        });
      }

      setSignatureWarning({
        status: risk.status,
        signatureCount: risk.signatureCount,
        owner,
        delivery,
      });
      return;
    }

    await performEditablePdfSave(owner, addToast, undefined, delivery);
  };

  const handleSignedSaveCancel = () => {
    savePreflightSequence.current += 1;
    setSignatureWarning(null);
  };

  const handleSignedSaveContinue = () => {
    const warning = signatureWarning;
    savePreflightSequence.current += 1;
    setSignatureWarning(null);
    if (warning && isDocumentMutationOwnerCurrent(warning.owner)) {
      void performEditablePdfSave(warning.owner, addToast, undefined, warning.delivery);
    }
  };

  const handleFlattenedExport = async (kind: 'annotated' | 'review') => {
    if ((!workingBytes || !fileName) && !blankWriterMeta) return;
    const owner = captureDocumentMutationOwner();
    const command = { type: 'EXPORT_REVIEW_SNAPSHOT' as const };
    beginExportOperation('Building flattened export…');
    const operation = useSessionStore.getState().saveState;
    const ownsStatus = () => isDocumentSessionOwnerCurrent(owner) &&
      useSessionStore.getState().saveState === operation;
    try {
      const { bytes, warnings = [] } = await buildCurrentFlattenedPdf();
      if (!ownsStatus()) return;
      if (!isDocumentMutationOwnerCurrent(owner)) {
        const message = 'The PDF changed during export. Start the export again.';
        useSessionStore.setState({ saveState: { status: 'idle', message } });
        addToast({ type: 'info', title: 'Export Cancelled', message });
        return;
      }
      const exportName = blankWriterMeta
        ? `${safeDownloadBaseName(blankWriterMeta.title)}.writer-flattened${warnings.length ? '-with-warnings' : ''}.pdf`
        : `${(fileName ?? 'document.pdf').replace(/\.pdf$/i, '')}-${kind}${warnings.length ? '-with-warnings' : ''}.pdf`;
      const delivery = await FileAdapter.deliverPdfCopy(bytes, exportName);
      if (!ownsStatus()) return;
      if (delivery === 'saved') {
        const message = `Exported ${exportName}.` + (warnings.length ? '\n' + warnings.join('\n') : '');
        completeSaveOperation(message);
        recordSaveExportAction(command, 'success', message);
        addToast({ type: warnings.length ? 'info' : 'success', title: warnings.length ? 'Exported with warnings' : 'Exported Successfully', message });
        return;
      }
      const cancelled = delivery === 'cancelled';
      const message = cancelled
        ? 'Export cancelled. No download started.'
        : `Download started for ${exportName}; browser file receipt cannot be verified.` + (warnings.length ? '\n' + warnings.join('\n') : '');
      useSessionStore.setState({ saveState: { status: 'idle', message } });
      if (!cancelled) recordSaveExportAction({ type: 'DOWNLOAD_PROCESSED_PDF' }, 'success', message);
      addToast({ type: 'info', title: cancelled ? 'Export Cancelled' : warnings.length ? 'Export download with warnings' : 'Download Started', message });
    } catch (err) {
      if (!ownsStatus()) return;
      const message = err instanceof Error ? err.message : String(err);
      logError('session', 'Failed to export flattened PDF', { error: message, fileName });
      failSaveOperation(message);
      recordSaveExportAction(command, 'failure', message);
      addToast({
        type: 'error',
        title: 'Export Failed',
        message: `Failed to export the document: ${message}`,
      });
    }
  };

  const handleDownload = () => {
    if (!workingBytes || !fileName) {
      return;
    }
    FileAdapter.downloadBytes(workingBytes, fileName);
    recordSaveExportAction({ type: 'DOWNLOAD_PROCESSED_PDF' }, 'success', `Downloaded ${fileName}`);
  };

  return (
    <>
      <div role="group" aria-label="File controls" className="flex items-center space-x-1">
      <Tooltip content="New Blank Document">
        <Button variant="ghost" size="icon" aria-label="New Blank Document" className="h-8 w-8"
          onClick={(event) => openBlankDocumentDialog('pdf', event.currentTarget)}>
          <FilePlus2 className="size-4" />
        </Button>
      </Tooltip>
      <Tooltip content="Open PDF">
        <Button variant="ghost" size="icon" aria-label="Open PDF" className="h-8 w-8" onClick={handleOpen}>
          <FolderOpen className="w-4 h-4" />
        </Button>
      </Tooltip>

      {isBlankWriterDocument ? (<>
        <Tooltip content="Download an editable DocPlane project (ZIP)">
          <Button aria-label="Save Writer Project" variant="ghost" size="sm" className="h-8 gap-1.5"
            onClick={() => void handleWriterProjectSave()}>
            <Save className="w-4 h-4" />
            <span>Save Writer Project</span>
          </Button>
        </Tooltip>
        <Tooltip content="Export flattened PDF">
          <Button aria-label="Export flattened PDF" variant="ghost" size="sm" className="h-8 gap-1.5"
            onClick={() => void handleFlattenedExport('annotated')}>
            <FileOutput className="w-4 h-4" />
            <span>Export PDF</span>
          </Button>
        </Tooltip>
      </>) : (<>
      <Tooltip content="Save">
        <Button aria-label="Save" variant="ghost" size="icon" className="h-8 w-8 relative" onClick={() => void handleSave()} disabled={!workingBytes}>
          <Save className="w-4 h-4" />
          {isDirty && (
            <span className="absolute top-1 right-1 w-2 h-2 bg-blue-500 rounded-full border border-white dark:border-slate-900" />
          )}
        </Button>
      </Tooltip>

      <Tooltip content="Export flattened PDF">
        <Button variant="ghost" size="icon" aria-label="Export flattened PDF" className="h-8 w-8" onClick={() => void handleFlattenedExport('annotated')} disabled={!workingBytes}>
          <FileOutput className="w-4 h-4" />
        </Button>
      </Tooltip>

      <FileWordLayoutChoice disabled={!workingBytes||!documentKey}/>
      <Tooltip content="Convert PDF to Word — all pages, editable DOCX">
        <Button variant="ghost" size="sm" aria-label="Convert PDF to Word" data-testid="convert-pdf-to-word" className="h-8 shrink-0 gap-1.5" disabled={!workingBytes||!documentKey} onClick={()=>{
          if(!requestPdfToWord(isMobile))addToast({type:'info',title:'Convert PDF to Word',message:'Open a PDF with pages to convert.'});
        }}>
          <FileText className="w-4 h-4"/><span>PDF to Word</span>
        </Button>
      </Tooltip>

      <Tooltip content="Export PDF/A (Archival)">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Export PDF/A"
          data-testid="toolbar-export-pdfa-btn"
          className="h-8 w-8"
          onClick={() => setPdfADialogOpen(true)}
          disabled={!workingBytes}
        >
          <ShieldCheck className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content="Export Review">
        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => void handleFlattenedExport('review')} disabled={!workingBytes}>
          <FileOutput className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content="Download PDF without pending edits">
        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={handleDownload} disabled={!workingBytes}>
          <Download className="w-4 h-4" />
        </Button>
      </Tooltip>
      </>)}

      <Tooltip content="Print PDF (Ctrl+P)">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Print PDF"
          data-testid="toolbar-print-btn"
          className="h-8 w-8"
          onClick={handlePrint}
          disabled={!canPrint}
        >
          <Printer className="w-4 h-4" />
        </Button>
      </Tooltip>
      <Button variant="ghost" size="sm" className="h-8 shrink-0 gap-1 px-1.5"
        aria-label="… More" aria-haspopup="dialog" aria-expanded={popup?.kind === 'more'} aria-controls={moreId}
        onClick={event => togglePopup('more', event.currentTarget)}>
        <span aria-hidden="true">…</span><span>More</span>
      </Button>
      <Tooltip content="Recovery">
        <Button variant="ghost" size="sm" aria-label="Recovery" className="h-8 shrink-0 gap-1 px-1.5"
          aria-haspopup="dialog" aria-expanded={popup?.kind === 'recovery'} aria-controls={recoveryId}
          disabled={!workingBytes && !documentKey} onClick={event => togglePopup('recovery', event.currentTarget)}>
          <LifeBuoy aria-hidden="true" className="size-4" />
          <span className="hidden sm:inline">Recovery</span>
        </Button>
      </Tooltip>
      </div>

      {popup?.kind === 'more' && <FileToolbarPopup anchor={popup.anchor} id={moreId} label="File More" dismiss={dismissPopup}>
        <Button variant="ghost" size="sm" className={filePopupRow} onClick={() => {
          finishPopupAction();
          void cleanupNativeAssets(addToast);
        }}>Clean unused assets</Button>
      </FileToolbarPopup>}
      {popup?.kind === 'recovery' && <FileToolbarPopup anchor={popup.anchor} id={recoveryId} label="File Recovery" dismiss={dismissPopup}>
        {workingBytes && <>
          <Button variant="ghost" size="sm" className={filePopupRow} onClick={() => {
            finishPopupAction();
            void handleSave('download-editable');
          }}>Download editable copy</Button>
          <Button variant="ghost" size="sm" className={filePopupRow} disabled={!recoveryIncomplete && !isDirty} onClick={() => {
            finishPopupAction();
            void downloadCurrentAnnotationRecovery(addToast);
          }}>Download recovery data</Button>
          <Button variant="ghost" size="sm" className={filePopupRow} onClick={() => {
            finishPopupAction();
            requestRecoveryImport();
          }}>Import recovery data</Button>
          {historyJournalId && <Button variant="ghost" size="sm" className={filePopupRow}
            onClick={() => void browseHistoryArchives()}>History recovery</Button>}
          {!!historyJournalId && historyArchiveJournal === historyJournalId && historyArchives.length > 0 && <>
            <select aria-label="Archived history version" className="w-full rounded border border-slate-300 bg-white p-1.5 text-xs dark:border-slate-700 dark:bg-slate-900" value={historyArchiveName}
              onChange={event => setHistoryArchiveName(event.target.value)}>
              {historyArchives.map(version => <option key={version.name} value={version.name}>{new Date(version.updatedAt).toLocaleString()} · {version.transactionCount} edits</option>)}
            </select>
            <Button variant="ghost" size="sm" className={filePopupRow} onClick={() => {
              finishPopupAction();
              void restoreHistoryArchive();
            }}>Restore version</Button>
            <Button variant="ghost" size="sm" className={filePopupRow} onClick={() => {
              setHistoryArchives([]);
              setHistoryArchiveName('');
            }}>Cancel</Button>
          </>}
        </>}
        {documentKey && <Button variant="ghost" size="sm" className={filePopupRow} onClick={() => {
          finishPopupAction();
          document.dispatchEvent(new Event('docplane:writer-recovery'));
        }}>Recover Writer draft</Button>}
      </FileToolbarPopup>}

      {signatureWarning ? (
        <SignedPdfRewriteWarningDialog
          status={signatureWarning.status}
          signatureCount={signatureWarning.signatureCount}
          onCancel={handleSignedSaveCancel}
          onContinue={handleSignedSaveContinue}
        />
      ) : null}

      {pdfADialogOpen ? (
        <PdfAExportDialog
          isOpen
          onClose={() => setPdfADialogOpen(false)}
        />
      ) : null}
    </>
  );
};

/** File and OCR use the same preference; the compact File control does
 * not start conversion or create another OCR request. */
function FileWordLayoutChoice({disabled}:{disabled:boolean}){
 const physical=useOcrWordOptions(s=>s.preserveSourcePageGeometry);
 return <select aria-label="File Word layout" title="Word document layout" data-testid="file-word-layout"
  className="h-8 shrink-0 rounded border border-current/20 bg-transparent px-1 text-xs"
  disabled={disabled} value={physical?'source-layout':'natural-flow'}
  onChange={e=>chooseWordLayout(e.target.value==='source-layout'?'source-layout':'natural-flow')}>
  <option value="source-layout">Source layout</option>
  <option value="natural-flow">Natural flow</option>
 </select>;
}
