import {
  evaluateExistingTextUiCapability,
  type ExistingTextUiCapability,
  type ExistingTextUiEvaluationInput,
} from './PdfLibExistingTextUiEvaluation';

export interface ExistingTextAnalysisRequest {
  id: number;
  pdfBytes?: Uint8Array;
  input: Omit<ExistingTextUiEvaluationInput, 'pdfBytes' | 'signal'>;
}

export type ExistingTextAnalysisResponse = { id: number } & (
  { capability: ExistingTextUiCapability } | { error: string }
);

let pdfBytes: Uint8Array | undefined;

self.onmessage = async (event: MessageEvent<ExistingTextAnalysisRequest>) => {
  const { id, input } = event.data;
  pdfBytes ??= event.data.pdfBytes;
  let response: ExistingTextAnalysisResponse;
  try {
    if (!pdfBytes) throw new Error('The PDF text analysis worker has no document.');
    const capability = await evaluateExistingTextUiCapability({ ...input, pdfBytes });
    response = { id, capability };
  } catch (error) {
    response = { id, error: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(response);
};
