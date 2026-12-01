import { pdfLib } from '@/core/pdf/lazyPdfLib';
import type { WriterDocumentMetaV2, WriterElementV2 } from '../types';
import { drawBlankWriterFlowIntoDocument, planBlankWriterFlow } from './flattenedPdfExport';

export async function prepareBlankWriterFlowPreview(meta: WriterDocumentMetaV2, elements: readonly WriterElementV2[]) {
  const plan = await planBlankWriterFlow(meta, elements);
  if (!plan) return null;
  const { PDFDocument } = await pdfLib();
  const doc = await PDFDocument.create();
  for (let i = 0; i < plan.pageCount; i += 1) {
    doc.addPage([meta.pageSetup.width, meta.pageSetup.height]);
  }
  await drawBlankWriterFlowIntoDocument(doc, plan);
  return {
    story: plan.story,
    pageCount: plan.pageCount,
    fragments: plan.fragments.map(({ pageIndex, rect, parts, table }) => ({ pageIndex, rect, hasText: !!(parts.length || table) })),
    bytes: await doc.save(),
  };
}

export type BlankWriterFlowPreview = NonNullable<Awaited<ReturnType<typeof prepareBlankWriterFlowPreview>>>;
