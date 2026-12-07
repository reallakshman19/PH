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

async function buildPreview(bytes: Uint8Array, elements: WriterElementV2[], graph: PageGraph,storyId?:string) {
  const source = await getSource(bytes);
  const plan = await planExistingPdfWriterFlow(source, normalizeWriterPageAnchors(elements, graph),undefined,storyId);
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

// Share one committed preview and one draft per source. A cell edit must
// not evict the exact original preview needed by Esc or by another page.
type PreviewSlot = { graph: PageGraph; elements: WriterElementV2[]; result: ReturnType<typeof buildPreview> };
const previews = new WeakMap<Uint8Array, Map<string|undefined,{ committed?: PreviewSlot; draft?: PreviewSlot }>>();
export function previewExistingPdfWriterFlow(bytes: Uint8Array, elements: WriterElementV2[], graph: PageGraph, isDraft = false,storyId?:string) {
  const slot = isDraft ? 'draft' : 'committed';
  const byStory=previews.get(bytes)??new Map<string|undefined,{committed?:PreviewSlot;draft?:PreviewSlot}>();
  // Remove previews belonging to deleted stories, retaining other active stories.
  for(const id of byStory.keys())if(id!==undefined&&!elements.some(element=>element.id===id&&element.pdfFlowSlots!==undefined))byStory.delete(id);
  const slots = byStory.get(storyId) ?? {};
  const known = slots[slot];
  if (known?.graph === graph && known.elements === elements) return known.result;
  const result = buildPreview(bytes, elements, graph,storyId);
  const entry = { graph, elements, result };
  slots[slot] = entry;
  byStory.set(storyId,slots);previews.set(bytes, byStory);
  // Temporary failures must not permanently poison a preview basis.
  void result.catch(() => { if (slots[slot] === entry) delete slots[slot]; });
  return result;
}
