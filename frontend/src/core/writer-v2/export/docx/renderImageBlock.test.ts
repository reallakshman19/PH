import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { buildWriterDocxDocument } from './buildWriterDocxDocument';
import { createWriterPageSetup } from '../../writerDocumentMode';

const tiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZqkAAAAASUVORK5CYII=';
const assets = { getImageAsset: async () => null };
const blocks = [{ type: 'image' as const, src: tiny, width: 200, height: 100, altText: 'Image alt',
  caption: 'Caption first line\nCaption second line' }];

describe('native DOCX figure paragraphs', () => {
  it('uses image bytes as the aspect-ratio authority and keeps a multiline caption intact', async () => {
    const result = await buildWriterDocxDocument({ blocks, assets });
    expect(result.diagnostics.every(item => item.level !== 'error')).toBe(true);
    const xml = await (await JSZip.loadAsync(result.bytes)).file('word/document.xml')!.async('string');
    const dimensions = xml.match(/<wp:extent cx="(\d+)" cy="(\d+)"\s*\/>/)!;
    expect(dimensions[1]).toBe(dimensions[2]);
    expect(xml).toContain('<w:keepNext');
    expect(xml.match(/<w:keepLines\//g)).toHaveLength(2);
    expect(xml).toContain('Caption first line');
    expect(xml).toContain('Caption second line');
    expect(xml).toContain('<w:br');
  });

  it('reports a blocking diagnostic if the figure and caption cannot fit a full page', async () => {
    const pageSetup = createWriterPageSetup('Custom', { width: 210, height: 220, marginTop: 50, marginBottom: 50 });
    const result = await buildWriterDocxDocument({
      blocks: [{ ...blocks[0], caption: 'Keep the full line.\n'.repeat(30) }], assets, pageSetup,
    });
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ level: 'error', code: 'FIGURE_LAYOUT_UNSAFE' }));
  });
});
