import React from 'react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { downloadPreparedPrintPdf, openPreparedPrintPdf, preparePrintPdf, prepareSourceOnlyPrintPdf, PrintAnnotationRecoveryError, type PreparedPrintPdf } from '@/core/document/printPdfWorkflow';
import { error as logError } from '@/core/logger/service';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';

type PrintState = { status: 'preparing' }
  | { status: 'ready'; pdf: PreparedPrintPdf }
  | { status: 'failed'; message: string; canPrintSource?: boolean };

const changedMessage = 'The document changed while the print PDF was being prepared. Close this dialog and try again.';

export function PrintPdfDialog({ owner, onClose }: { owner: DocumentMutationOwner; onClose: () => void }) {
  const [state, setState] = React.useState<PrintState>({ status: 'preparing' });
  const [notice, setNotice] = React.useState('');

  React.useEffect(() => {
    const controller = new AbortController();
    void preparePrintPdf(controller.signal).then(pdf => {
      if (controller.signal.aborted) return;
      setState(isDocumentMutationOwnerCurrent(owner) ? { status: 'ready', pdf } : { status: 'failed', message: changedMessage });
    }).catch(error => {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : 'Unable to prepare this document for printing.';
      logError('session', 'Failed to prepare PDF for printing', { error: message });
      const source = prepareSourceOnlyPrintPdf(owner);
      if (source) setState({ status: 'ready', pdf: { ...source, warnings: ['Print preparation unavailable; original source only. Pending edits remain open. ' + message] } });
      else setState({ status: 'failed', message, canPrintSource: error instanceof PrintAnnotationRecoveryError });
    });
    return () => controller.abort();
  }, [owner]);

  function deliver(method: 'preview' | 'download') {
    if (state.status !== 'ready') return;
    if (!isDocumentMutationOwnerCurrent(owner)) {
      setState({ status: 'failed', message: changedMessage });
      return;
    }
    if (method === 'preview') {
      if (openPreparedPrintPdf(state.pdf)) onClose();
      else setNotice('The browser did not open a preview. Download the print PDF and open it in your PDF viewer.');
    } else {
      downloadPreparedPrintPdf(state.pdf);
      onClose();
    }
  }

  return (
    <Modal isOpen title="Print PDF" onClose={onClose}>
      <div className="space-y-4">
        {state.status === 'preparing' && <p role="status">Preparing a PDF with the current edits…</p>}
        {state.status === 'failed' && <p role="alert">{state.message}</p>}
        {state.status === 'ready' && <p role="status">Print PDF ready. Open the preview and use your PDF viewer’s Print button.</p>}
        {state.status === 'ready' && Boolean(state.pdf.warnings?.length) && <p role="alert" className="whitespace-pre-line text-amber-700 dark:text-amber-300">{state.pdf.warnings?.join('\n')}</p>}
        {notice && <p role="alert">{notice}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          {state.status === 'failed' && state.canPrintSource && (
            <Button variant="secondary" onClick={() => {
              const pdf = prepareSourceOnlyPrintPdf(owner);
              if (!pdf) {
                setState({ status: 'failed', message: changedMessage });
                return;
              }
              downloadPreparedPrintPdf(pdf);
              onClose();
            }}>Download PDF without unsaved markup</Button>
          )}
          {state.status === 'ready' && <>
            <Button variant="secondary" onClick={() => deliver('download')}>Download print PDF</Button>
            <Button onClick={() => deliver('preview')}>Open print preview</Button>
          </>}
        </div>
      </div>
    </Modal>
  );
}
