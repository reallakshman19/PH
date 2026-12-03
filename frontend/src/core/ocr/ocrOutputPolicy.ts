import type { OcrDiagnostic, OcrDocumentResult } from './types';

// Build-time test flag: injecting a registry or browser global cannot enable
// fixture recognition in a production bundle.
export function isOcrTestRuntime(): boolean {
  return import.meta.env.MODE === 'test' && typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
}

export const TEST_OCR_NOTICE = 'This project contains test OCR text. It was not used. Your PDF and marked areas are intact. Run OCR again to replace it.';
export const UNVERIFIED_OCR_NOTICE = 'Saved OCR could not be verified for this PDF. Run OCR again before using its text.';
export const OCR_ENGINE_UNAVAILABLE = 'This OCR engine is not available. Select Tesseract.js OCR and retry.';

const productionEngines = new Set(['tesseract-js', 'tesseract-wasm-orchestrated']);
const fixtureEngines = new Set(['mock', 'demo-fixture']);
type Origin = Pick<OcrDocumentResult, 'engineId' | 'diagnostics'> & {
  pages?: readonly { diagnostics?: readonly OcrDiagnostic[] }[];
};

export function canRunOcrEngine(engineId: string): boolean {
  return isOcrTestRuntime() || productionEngines.has(engineId);
}

export function classifyOcrOrigin(origin: Origin): 'recognized' | 'fixture' | 'unverified' {
  const hasFixture = (diagnostics?: readonly OcrDiagnostic[]) =>
    diagnostics?.some((entry) => entry.code === 'MOCK_ENGINE_USED');
  if (fixtureEngines.has(origin.engineId) || hasFixture(origin.diagnostics)
      || origin.pages?.some((page) => hasFixture(page.diagnostics))) return 'fixture';
  return productionEngines.has(origin.engineId) ? 'recognized' : 'unverified';
}

export function ocrOutputIssue(origin: Origin | null | undefined): string | null {
  if (!origin || isOcrTestRuntime()) return null;
  const kind = classifyOcrOrigin(origin);
  return kind === 'fixture' ? TEST_OCR_NOTICE : kind === 'unverified' ? UNVERIFIED_OCR_NOTICE : null;
}

export function assertOcrOutput(origin: Origin | null | undefined): void {
  const issue = ocrOutputIssue(origin);
  if (issue) throw new Error(issue);
}
