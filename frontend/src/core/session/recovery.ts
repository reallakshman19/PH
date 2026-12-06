import { FileAdapter } from '@/adapters/file/FileAdapter';
import { composeCommittedPdf } from '@/core/document/commitPipeline';
import type { PdfAnnotation } from '@/core/annotations/types';
import type { PlacedElement } from '@/core/callout/types';

export async function emergencyDownloadCommittedPdf(input: {
  workingBytes: Uint8Array;
  fileName: string;
  annotations: PdfAnnotation[];
  writerElements: PlacedElement[];
}): Promise<void> {
  const committed = await composeCommittedPdf({
    baseBytes: input.workingBytes,
    annotations: input.annotations,
    writerElements: input.writerElements,
    recoverIndependentStages: true,
    // An emergency copy must never infer authority for rewriting original objects.
    nativeAuthorizationWarning: 'Emergency recovery preserves source-native annotations.',
  });

  const safeName = input.fileName.replace(/\.pdf$/i, '') + '-recovery-with-warnings.pdf';
  FileAdapter.downloadBytes(committed.bytes, safeName);
}
