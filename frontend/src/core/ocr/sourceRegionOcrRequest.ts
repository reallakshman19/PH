import { create } from 'zustand';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import { useEditorStore } from '@/core/editor/store';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';

type Request = {
  id: string;
  document: PDFDocumentProxy;
  page: PDFPageProxy;
  owner: DocumentMutationOwner;
  region: SourceRegion;
};

// In-memory handoff only. Never becomes ordinary page OCR or project data.
export const useSourceRegionOcrRequest = create<{ request: Request | null }>(() => ({request:null}));

export function performSourceRegionOcr(input: Omit<Request, 'id'>) {
  if (!isDocumentMutationOwnerCurrent(input.owner) || input.page.pageNumber !== input.region.pageNumber) return;
  useSourceRegionOcrRequest.setState({request:{...input,id:crypto.randomUUID()}});
  const editor = useEditorStore.getState();
  editor.setSidebarTab('ocr');
  if (editor.leftPanelWidth < 10) editor.setLeftPanelWidth(24);
}

export function dismissSourceRegionOcr(id: string) {
  if (useSourceRegionOcrRequest.getState().request?.id === id) useSourceRegionOcrRequest.setState({request:null});
}
