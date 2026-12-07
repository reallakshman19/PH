import React from 'react';
import { RECOVERY_IMPORT_EVENT } from '@/core/document/recoveryImportRequest';
import { pdfSaveWriteAccessMessage, requestPdfSaveWriteAccess } from '@/adapters/file/pdfSavePermission';
import {
  openPdfFromPicker,
  importCurrentAnnotationRecovery,
  performEditablePdfSave,
} from '@/core/document/fileSaveWorkflow';
import { hasPrintableDocument } from '@/core/document/printPdfWorkflow';
import { PrintPdfDialog } from '@/components/dialogs/PrintPdfDialog';
import {
  queuePendingOrganizeAction,
  type OrganizeQuickAction,
} from '@/core/pdf-mutation/organizeWorkflowActions';
import {
  captureDocumentMutationOwner,
  isDocumentMutationOwnerCurrent,
  type DocumentMutationOwner,
} from '@/core/session/mutationOwner';
import { useSessionStore } from '@/core/session/store';
import { useEditorStore } from '@/core/editor/store';
import { useCalloutStore } from '@/core/callout/store';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { useToastStore } from '@/core/toast/store';
import { warn } from '@/core/logger/service';
import {
  inspectPdfSignatureRisk,
  type PdfSignatureRiskStatus,
} from '@/core/pdf-signatures/signatureRisk';
import { SignedPdfRewriteWarningDialog } from '@/components/toolbar/SignedPdfRewriteWarningDialog';
import { NewBlankDocumentDialog, type BlankReplacementConfirmation } from '@/components/dialogs/NewBlankDocumentDialog';
import { BLANK_DOCUMENT_EVENT, type BlankDocumentLauncher, type BlankDocumentRequest } from '@/core/document/blankDocumentTypes';
import { captureBlankReplacement, createBlankDocument, getBlankReplacementConfirmation, saveBeforeBlankReplacement, type BlankReplacement } from '@/core/document/newBlankDocument';
import { ensureRichTextEditing } from '@/core/writer-v2/ensureRichTextEditing';
import { exportCurrentWriterPdf } from '@/core/writer-v2/export/exportCurrentWriterPdf';
import {
  downloadWriterBytes,
  safeDownloadBaseName,
} from '@/core/writer-v2/export/downloadWriterFile';
import { activeCadSheet } from '@/core/engineering-canvas/standaloneDocument';
import { downloadCurrentStandaloneV3 } from '@/core/engineering-v3/standaloneLive';
import { HelpModal } from './HelpModal';
import type { ActiveMode, ActiveTool } from '@/core/editor/types';

const DRAW_MODE_TOOLS = new Set<ActiveTool>([
  'ink',
  'textbox',
  'shape-rect',
  'shape-ellipse',
  'shape-polygon',
  'shape-cloud',
  'line',
  'arrow',
]);

function modeForTool(tool: ActiveTool): ActiveMode {
  if (tool === 'select' || tool === 'hand') return 'view';
  return DRAW_MODE_TOOLS.has(tool) ? 'draw' : 'annotate';
}

export const GlobalCommandBridge: React.FC = () => {
  const recoveryInput = React.useRef<HTMLInputElement>(null);
  const addToast = useToastStore((state) => state.addToast);
  const [helpOpen, setHelpOpen] = React.useState(false);
  const [blankLauncher, setBlankLauncher] = React.useState<BlankDocumentLauncher | null>(null);
  const [blankError, setBlankError] = React.useState<string | null>(null);
  const [blankBusy, setBlankBusy] = React.useState(false);
  const blankOperation = React.useRef(false);
  const [pendingBlank, setPendingBlank] = React.useState<{
    request: BlankDocumentRequest;
    replacement: BlankReplacement;
    confirmation: BlankReplacementConfirmation;
  } | null>(null);
  const [signatureWarning, setSignatureWarning] = React.useState<{
    status: Extract<PdfSignatureRiskStatus, 'SIGNED' | 'UNKNOWN'>;
    signatureCount: number;
    owner: DocumentMutationOwner;
    delivery: 'save' | 'download-editable';
  } | null>(null);
  const savePreflightSequence = React.useRef(0);
  const [printOwner, setPrintOwner] = React.useState<DocumentMutationOwner | null>(null);
  const closePrint = React.useCallback(() => setPrintOwner(null), []);

  React.useEffect(() => {
    const onOpen = () => {
      void openPdfFromPicker(addToast);
    };

    const onSave = async () => {
      const sheet=activeCadSheet();
      if(sheet){
        try{await downloadCurrentStandaloneV3(sheet);}catch(e){addToast({type:'error',title:'CAD save failed',message:e instanceof Error?e.message:String(e)});}
        return;
      }
      const writer = useWriterV2Store.getState();
      if (writer.documentMeta?.mode === 'blankDocument') {
        void (async () => {
          try {
            const bytes = await exportCurrentWriterPdf({});
            const base = safeDownloadBaseName(writer.documentMeta?.title);
            downloadWriterBytes(bytes, `${base}.writer-flattened.pdf`, 'application/pdf');
            useSessionStore.getState().completeSaveOperation('Blank Writer PDF exported.');
          } catch (error) {
            useSessionStore.getState().failSaveOperation(
              error instanceof Error ? error.message : String(error),
            );
          }
        })();
        return;
      }

      const owner = captureDocumentMutationOwner();
      const workingBytes = owner.session.workingBytes;
      if (!workingBytes || !owner.session.fileName) {
        addToast({
          type: 'info',
          title: 'No Document Open',
          message: 'Open a PDF or start a blank document before saving.',
        });
        return;
      }
      if (owner.session.isEncryptedSource) {
        await performEditablePdfSave(owner, addToast);
        return;
      }

      let delivery: 'save' | 'download-editable' = 'save';
      const sequence = ++savePreflightSequence.current;
      const isCurrent = () => sequence === savePreflightSequence.current && isDocumentMutationOwnerCurrent(owner);
      if (owner.session.saveHandle) {
        const access = await requestPdfSaveWriteAccess(owner.session.saveHandle);
        if (!isCurrent()) return;
        if (access !== 'ready') {
          addToast({ type: 'info', title: 'Using separate copy', message: pdfSaveWriteAccessMessage(access) });
          delivery = 'download-editable';
        }
      }
      const risk = await inspectPdfSignatureRisk(workingBytes);
      if (!isCurrent()) return;
      if (risk.status === 'SIGNED' || risk.status === 'UNKNOWN') {
        if (risk.status === 'UNKNOWN') {
          warn('session', 'Unable to determine PDF signature state before Save', {
            reason: risk.reason,
            fileName: owner.session.fileName,
          });
        }
        setSignatureWarning({ status: risk.status, signatureCount: risk.signatureCount, owner, delivery });
        return;
      }
      await performEditablePdfSave(owner, addToast, undefined, delivery);
    };

    const onTool = (event: Event) => {
      const detail = (event as CustomEvent<string | undefined>).detail;
      if (!detail) return;

      const session = useSessionStore.getState();
      const isBlank = useWriterV2Store.getState().documentMeta?.mode === 'blankDocument';
      if (!session.workingBytes && !isBlank) {
        addToast({
          type: 'info',
          title: 'Open a Document First',
          message: 'Open a PDF or create a blank document to use workspace tools.',
        });
        return;
      }

      if (detail === 'writer-rich-box') {
        useEditorStore.getState().setActiveMode('write');
        useEditorStore.getState().setActiveTool('select');
        useCalloutStore.getState().setActiveTool('select');
        if (!useWriterV2Store.getState().currentDocumentFingerprint && session.documentKey) {
          useWriterV2Store.getState().hydrateWriterSession({
            documentFingerprint: session.documentKey,
            elements: [],
          });
        }
        void ensureRichTextEditing({ starterTemplate: 'authoringCard' });
        return;
      }

      const tool = detail as ActiveTool;
      useCalloutStore.getState().setActiveTool('select');
      useWriterV2Store.getState().setActiveWriterTool('select');
      useEditorStore.getState().setActiveMode(modeForTool(tool));
      useEditorStore.getState().setActiveTool(tool);
    };

    const onHelp = () => {
      setHelpOpen(true);
    };

    const onNewBlank = (event: Event) => {
      if (blankOperation.current) return;
      const detail = (event as CustomEvent<BlankDocumentLauncher | undefined>).detail;
      setBlankLauncher((current) => current ?? detail ?? { mode: 'pdf' });
    };

    const onPrint = () => {
      if (!hasPrintableDocument()) {
        addToast({ type: 'info', title: 'No Document Open', message: 'Open a PDF or start a blank document before printing.' });
        return;
      }
      const owner = captureDocumentMutationOwner();
      setPrintOwner(current => current ?? owner);
    };

    const onOrganizeAction = (event: Event) => {
      const action = (event as CustomEvent<OrganizeQuickAction | undefined>).detail;
      if (!action) return;
      const editor = useEditorStore.getState();
      if (editor.activeMode !== 'organize') {
        queuePendingOrganizeAction(action);
        editor.setActiveMode('organize');
      }
    };

    const onRecoveryImport = () => {
      if (useSessionStore.getState().workingBytes) recoveryInput.current?.click();
    };
    document.addEventListener(RECOVERY_IMPORT_EVENT, onRecoveryImport);
    document.addEventListener('pdf-hub:open', onOpen);
    document.addEventListener('pdf-hub:save', onSave);
    document.addEventListener('pdf-hub:print', onPrint);
    document.addEventListener('pdf-hub:organize-action', onOrganizeAction);
    document.addEventListener('pdf-hub:tool', onTool);
    document.addEventListener('pdf-hub:help', onHelp);
    document.addEventListener(BLANK_DOCUMENT_EVENT, onNewBlank);

    return () => {
      document.removeEventListener(RECOVERY_IMPORT_EVENT, onRecoveryImport);
      document.removeEventListener('pdf-hub:open', onOpen);
      document.removeEventListener('pdf-hub:save', onSave);
      document.removeEventListener('pdf-hub:print', onPrint);
      document.removeEventListener('pdf-hub:organize-action', onOrganizeAction);
      document.removeEventListener('pdf-hub:tool', onTool);
      document.removeEventListener('pdf-hub:help', onHelp);
      document.removeEventListener(BLANK_DOCUMENT_EVENT, onNewBlank);
    };
  }, [addToast]);

  function closeBlankDialog() {
    setBlankLauncher(null);
    setBlankError(null);
    setPendingBlank(null);
  }

  async function finishBlankCreation(request: BlankDocumentRequest, replacement: BlankReplacement, save: boolean) {
    if (blankOperation.current) return;
    blankOperation.current = true;
    setBlankBusy(true);
    setBlankError(null);
    try {
      if (save) await saveBeforeBlankReplacement(replacement);
      await createBlankDocument(request, replacement);
      closeBlankDialog();
    } catch (error) {
      setPendingBlank(null);
      setBlankError(error instanceof DOMException && error.name === 'AbortError'
        ? 'Save cancelled. Your current document is still open.'
        : error instanceof Error ? error.message : 'Document creation failed. Please try again.');
    } finally {
      blankOperation.current = false;
      setBlankBusy(false);
    }
  }

  function handleCreateBlank(request: BlankDocumentRequest) {
    if (blankOperation.current) return;
    const replacement = captureBlankReplacement();
    const confirmation = getBlankReplacementConfirmation(replacement);
    if (confirmation) {
      setBlankError(null);
      setPendingBlank({ request, replacement, confirmation });
      return;
    }
    void finishBlankCreation(request, replacement, false);
  }

  return (
    <>
      <input ref={recoveryInput} type="file" accept=".json,application/json" hidden aria-label="Recovery data file"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void importCurrentAnnotationRecovery(file, addToast);
        }} />
      {printOwner && <PrintPdfDialog owner={printOwner} onClose={closePrint} />}
      <HelpModal isOpen={helpOpen} onClose={() => setHelpOpen(false)} />
      {blankLauncher && (
        <NewBlankDocumentDialog
          initialMode={blankLauncher.mode}
          trigger={blankLauncher.trigger}
          busy={blankBusy}
          error={blankError}
          confirmation={pendingBlank?.confirmation ?? null}
          onCancel={closeBlankDialog}
          onCreate={handleCreateBlank}
          onKeepEditing={closeBlankDialog}
          onConfirm={(save) => {
            if (pendingBlank) void finishBlankCreation(pendingBlank.request, pendingBlank.replacement, save);
          }}
        />
      )}
      {signatureWarning ? (
        <SignedPdfRewriteWarningDialog
          status={signatureWarning.status}
          signatureCount={signatureWarning.signatureCount}
          onCancel={() => {
            savePreflightSequence.current += 1;
            setSignatureWarning(null);
          }}
          onContinue={() => {
            const { owner, delivery } = signatureWarning;
            savePreflightSequence.current += 1;
            setSignatureWarning(null);
            if (isDocumentMutationOwnerCurrent(owner)) {
              void performEditablePdfSave(owner, addToast, undefined, delivery);
            }
          }}
        />
      ) : null}
    </>
  );
};
