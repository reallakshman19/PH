import type { ScaleCalibration } from '@/core/annotations/calibration';
import type { WriterPageSetupV2 } from '@/core/writer-v2/types';

export type BlankDocumentMode = 'pdf' | 'writer' | 'canvas';

type BlankSheet = { title: string; width: number; height: number };

export type BlankDocumentRequest =
  | (BlankSheet & { mode: 'pdf'; pageCount: number })
  | (BlankSheet & { mode: 'canvas'; calibration: ScaleCalibration; grid: boolean; snap: boolean; pdfBacked?: boolean })
  | { mode: 'writer'; title: string; pageCount: number; pageSetup: WriterPageSetupV2 };

export const BLANK_DOCUMENT_EVENT = 'pdf-hub:new-blank';

export interface BlankDocumentLauncher {
  mode: BlankDocumentMode;
  trigger?: HTMLElement;
}

export function openBlankDocumentDialog(mode: BlankDocumentMode = 'pdf', trigger?: HTMLElement): void {
  document.dispatchEvent(new CustomEvent<BlankDocumentLauncher>(BLANK_DOCUMENT_EVENT, {
    detail: { mode, trigger },
  }));
}
