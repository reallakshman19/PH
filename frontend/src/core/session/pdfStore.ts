import { create } from 'zustand';
import type { PDFDocumentProxy } from 'pdfjs-dist';

export interface PdfRenderBasis {
  documentKey: string | null;
  workingBytes: Uint8Array | null;
  sessionGeneration: number;
}

interface PdfStore {
  pdfDoc: PDFDocumentProxy | null;
  pdfRenderBasis: PdfRenderBasis | null;
  setPdfDoc: (doc: PDFDocumentProxy | null, basis?: PdfRenderBasis) => void;
}

export const usePdfStore = create<PdfStore>((set) => ({
  pdfDoc: null,
  pdfRenderBasis: null,
  setPdfDoc: (pdfDoc, basis) => set({ pdfDoc, pdfRenderBasis: pdfDoc ? basis ?? null : null }),
}));
