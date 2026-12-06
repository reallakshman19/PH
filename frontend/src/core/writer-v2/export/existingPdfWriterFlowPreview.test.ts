import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { PageGraph } from '@/core/pages/types';
import type { WriterElementV2 } from '../types';
import { previewExistingPdfWriterFlow } from './existingPdfWriterFlowPreview';

describe('existing PDF Writer preview ownership', () => {
  it('keeps committed preview identity when a transient cell projection is rendered', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([500, 600]);
    const bytes = await pdf.save();
    const graph: PageGraph = { pages: [] };
    const committed: WriterElementV2[] = [];
    const draft: WriterElementV2[] = [];
    const original = previewExistingPdfWriterFlow(bytes, committed, graph);
    const editing = previewExistingPdfWriterFlow(bytes, draft, graph, true);

    expect(editing).not.toBe(original);
    expect(previewExistingPdfWriterFlow(bytes, committed, graph)).toBe(original);
    expect(previewExistingPdfWriterFlow(bytes, draft, graph, true)).toBe(editing);
    const moved = previewExistingPdfWriterFlow(bytes, committed, { pages: [] });
    expect(moved).not.toBe(original);
    await Promise.all([original, editing, moved]);
  });
});
