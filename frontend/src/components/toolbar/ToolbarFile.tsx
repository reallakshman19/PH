import React from 'react';
import { Button } from '@/components/ui/Button';
import { FolderOpen, Save, Download, FileOutput, ShieldCheck, Printer, FilePlus2 } from 'lucide-react';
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
  importCurrentAnnotationRecovery,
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

export const ToolbarFile: React.FC = () => {
  const [signatureWarning, setSignatureWarning] = React.useState<{
    status: Extract<PdfSignatureRiskStatus, 'SIGNED' | 'UNKNOWN'>;
    signatureCount: number;
    owner: DocumentMutationOwner;
    delivery: 'save' | 'download-editable';
  } | null>(null);
  const [pdfADialogOpen, setPdfADialogOpen] = React.useState(false);
  const savePreflightSequence = React.useRef(0);
  const recoveryInput = React.useRef<HTMLInputElement>(null);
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
    fileName,
    isDirty,
    recordSaveExportAction,
    beginExportOperation,
    completeSaveOperation,
    failSaveOperation,
  } = useSessionStore(useShallow((state) => ({
    workingBytes: state.workingBytes,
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
      <div className="flex items-center space-x-1">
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

      <Button variant="ghost" size="sm" onClick={()=>void (async()=>{
        try{
          const {cleanUnusedNativeClipboardResources}=await import('@/core/pdf-annotations/nativeClipboardGc');
          const result=await cleanUnusedNativeClipboardResources();
          addToast({type:'info',title:'Native resource cleanup',message:result.removed.length+' unused resource(s) removed; '+result.reclaimedBytes+' bytes reclaimed. '+result.warnings.join(' '),duration:10000});
        }catch(cause){addToast({type:'info',title:'Native resources retained',message:String(cause)});}
      })()}>Clean unused assets</Button>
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

      <Tooltip content="Download editable copy">
        <Button variant="ghost" size="icon" aria-label="Download editable copy" className="h-8 w-8"
          onClick={() => void handleSave('download-editable')} disabled={!workingBytes}>
          <Download className="w-4 h-4" />
        </Button>
      </Tooltip>

      {workingBytes && (recoveryIncomplete || isDirty) && <Button variant="ghost" size="sm" onClick={() => void downloadCurrentAnnotationRecovery(addToast)}>Download recovery data</Button>}
      {workingBytes && <>
        <input ref={recoveryInput} type="file" accept=".json,application/json" hidden aria-label="Recovery data file"
          onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void importCurrentAnnotationRecovery(file, addToast); }} />
        <Button variant="ghost" size="sm" onClick={() => recoveryInput.current?.click()}>Import recovery data</Button>
        {historyJournalId&&<Button variant="ghost" size="sm" onClick={()=>void browseHistoryArchives()}>History recovery</Button>}
        {historyArchiveJournal===historyJournalId&&historyArchives.length>0&&<>
          <select aria-label="Archived history version" className="max-w-48 bg-transparent text-xs border rounded p-1" value={historyArchiveName}
            onChange={event=>setHistoryArchiveName(event.target.value)}>
            {historyArchives.map(version=><option key={version.name} value={version.name}>{new Date(version.updatedAt).toLocaleString()} · {version.transactionCount} edits</option>)}
          </select>
          <Button variant="ghost" size="sm" onClick={()=>void restoreHistoryArchive()}>Restore version</Button>
          <Button variant="ghost" size="sm" onClick={()=>{setHistoryArchives([]);setHistoryArchiveName('');}}>Cancel</Button>
        </>}
      </>}

      <Tooltip content="Export flattened PDF">
        <Button variant="ghost" size="icon" aria-label="Export flattened PDF" className="h-8 w-8" onClick={() => void handleFlattenedExport('annotated')} disabled={!workingBytes}>
          <FileOutput className="w-4 h-4" />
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
      </div>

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
