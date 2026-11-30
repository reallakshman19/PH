import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { animatePageDeletion } from '@/components/sidebar/thumbnails/animatePageDeletion';
import { commandBus } from '@/core/commands/bus';
import { materializePdfCommand } from '@/core/commands/types';
import { PAGE_DELETION_REQUEST, type PageDeletionRequest } from '@/core/events/pageDeletionRequest';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { useToastStore } from '@/core/toast/store';

interface PendingDeletion extends PageDeletionRequest {
  documentKey: string;
  workingBytes: Uint8Array;
  sessionGeneration: number;
}

function isCurrentDocument(request: PendingDeletion): boolean {
  const session = useSessionStore.getState();
  return session.documentKey === request.documentKey && session.workingBytes === request.workingBytes
    && getDocumentSessionGeneration() === request.sessionGeneration;
}

export function DeletePagesDialog() {
  const [pending, setPending] = useState<PendingDeletion | null>(null);
  const isDeleting = useRef(false);
  const addToast = useToastStore((state) => state.addToast);
  const close = useCallback(() => setPending(null), []);

  useEffect(() => {
    function open(event: Event) {
      if (isDeleting.current) return;
      const request = (event as CustomEvent<PageDeletionRequest>).detail;
      const { documentKey, workingBytes, pageCount } = useSessionStore.getState();
      if (!request || !documentKey || !workingBytes) return;

      const pageIndices = [...new Set(request.pageIndices)].sort((a, b) => a - b);
      if (!pageIndices.length || pageIndices.some((index) => !Number.isInteger(index) || index < 0 || index >= pageCount)) return;
      if (pageIndices.length >= pageCount) {
        addToast({ type: 'error', title: 'Delete Blocked', message: 'Cannot remove all pages from the document.' });
        return;
      }

      setPending({ ...request, pageIndices, documentKey, workingBytes, sessionGeneration: getDocumentSessionGeneration() });
    }

    window.addEventListener(PAGE_DELETION_REQUEST, open);
    return () => window.removeEventListener(PAGE_DELETION_REQUEST, open);
  }, [addToast]);

  const confirm = async (request: PendingDeletion) => {
    if (isDeleting.current) return;
    isDeleting.current = true;
    close();
    const animations: Animation[] = [];
    try {
      if (isCurrentDocument(request)) {
        animations.push(...animatePageDeletion(request.pageIndices));
        await Promise.allSettled(animations.map((animation) => animation.finished));
      }
      if (!isCurrentDocument(request)) {
        addToast({ type: 'info', title: 'Delete Cancelled', message: 'The PDF changed while this deletion was pending.' });
        return;
      }

      const result = await commandBus.execute({
        workingBytes: request.workingBytes,
        command: materializePdfCommand(
          { type: 'DELETE_PAGES', payload: { pageIndices: request.pageIndices } },
          request.source,
          request.documentKey,
        ),
      });
      if (!result.success) {
        if (result.error?.code !== 'CANCELLED') {
          addToast({ type: 'error', title: 'Delete Failed', message: result.error?.message ?? result.message });
        }
        return;
      }

      const count = request.pageIndices.length;
      addToast({ type: 'success', title: count === 1 ? 'Page deleted' : `${count} pages deleted` });
    } catch (error) {
      addToast({ type: 'error', title: 'Delete Failed', message: error instanceof Error ? error.message : String(error) });
    } finally {
      animations.forEach((animation) => animation.cancel());
      isDeleting.current = false;
    }
  };

  if (!pending) return null;

  const count = pending.pageIndices.length;
  const pages = pending.pageIndices.slice(0, 8).map((index) => index + 1).join(', ');
  const pageList = count > 8 ? `${pages} and ${count - 8} more` : pages;
  const title = count === 1 ? 'Delete page?' : `Delete ${count} pages?`;

  return (
    <Modal isOpen onClose={close} title={title}>
      <p className="mb-5">
        {count === 1 ? 'Page' : 'Pages'} <strong>{pageList}</strong> will be removed from this PDF.
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant="destructive" onClick={() => void confirm(pending)}>
          {count === 1 ? 'Delete page' : `Delete ${count} pages`}
        </Button>
      </div>
    </Modal>
  );
}
