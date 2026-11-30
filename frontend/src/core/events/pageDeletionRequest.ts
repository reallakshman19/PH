import type { PdfCommandSource } from '@/core/commands/types';

export const PAGE_DELETION_REQUEST = 'pdf-hub:delete-pages';

export interface PageDeletionRequest {
  pageIndices: number[];
  source: PdfCommandSource;
}

export function requestPageDeletion(pageIndices: number[], source: PdfCommandSource): void {
  window.dispatchEvent(new CustomEvent<PageDeletionRequest>(PAGE_DELETION_REQUEST, {
    detail: { pageIndices, source },
  }));
}
