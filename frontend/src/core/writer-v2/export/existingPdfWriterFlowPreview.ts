import { pdfLib } from '@/core/pdf/lazyPdfLib';
import type { PageGraph } from '@/core/pages/types';
import type { WriterElementV2 } from '../types';
import { normalizeWriterPageAnchors } from '../writerPageAnchor';
import { drawExistingPdfWriterFlow, planExistingPdfWriterFlow } from './flattenedPdfExport';
import { readPdfFlowPageBasis } from './pdfFlowPageBasis';

const sources = new WeakMap<Uint8Array, Promise<import('pdf-lib').PDFDocument>>();
function getSource(bytes: Uint8Array) {
  let promise = sources.get(bytes);
  if (!promise) {
    promise = pdfLib().then(({ PDFDocument }) => PDFDocument.load(bytes, { updateMetadata: false }));
    sources.set(bytes, promise);
  }
  return promise;
}

export async function readWriterSlotBasis(bytes: Uint8Array, pageIndex: number) {
  const page = (await getSource(bytes)).getPages()[pageIndex];
  if (!page) throw new Error('The PDF page is no longer available.');
  return readPdfFlowPageBasis(page);
}

async function buildPreview(bytes: Uint8Array, elements: WriterElementV2[], graph: PageGraph) {
  const source = await getSource(bytes);
  const plan = await planExistingPdfWriterFlow(source, normalizeWriterPageAnchors(elements, graph));
  if (!plan) return null;
  const { PDFDocument } = await pdfLib();
  const doc = await PDFDocument.create();
  for (const { basis } of plan.fragments) doc.addPage([basis.width, basis.height]);
  await drawExistingPdfWriterFlow(doc, plan, true);
  return { story: plan.story, remainingLines: plan.remainingLines, unplacedRows: plan.unplacedRows, warnings:plan.warnings, continuationPageCount:plan.continuationPageCount, bytes: await doc.save(),
    fragments: plan.fragments.map(({ pageIndex, approved, parts, table }, index) => ({
      pageIndex, rect: approved, previewPageIndex: index, painted: Boolean(parts.length || table),
    })),
  };
}
export type ExistingWriterFlowPreview = NonNullable<Awaited<ReturnType<typeof buildPreview>>>;

// All mounted page overlays share one preview per exact source/model basis.
const previews = new WeakMap<Uint8Array, {
  graph: PageGraph; elements: WriterElementV2[]; result: ReturnType<typeof buildPreview>;
}>();
export function previewExistingPdfWriterFlow(bytes: Uint8Array, elements: WriterElementV2[], graph: PageGraph) {
  const known = previews.get(bytes);
  if (known?.graph === graph && known.elements === elements) return known.result;
  const result = buildPreview(bytes, elements, graph);
  previews.set(bytes, { graph, elements, result });
  return result;
}
