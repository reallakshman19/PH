import { describe, expect, it } from 'vitest';
import { projectOcrToMarkdownDocument } from '../../export/ocrMarkdownProjection';
import type { OcrPageResult } from '../../types';
import { appendOcrRuledTableReview } from '../ocrRuledTableClient';
import { findOcrRuledTableRegions } from '../ocrRuledTableEvidence';

function rules(insideRule: boolean) {
  const width = 220;
  const height = 240;
  const gray = new Uint8Array(width * height).fill(250);
  for (const x of insideRule ? [18, 62, 196] : [18, 196]) {
    for (let y = 31; y <= 170; y += 1) gray[y * width + x] = 125;
  }
  for (const y of [31, 170]) {
    for (let x = 18; x <= 196; x += 1) gray[y * width + x] = 125;
  }
  return findOcrRuledTableRegions(gray, width, height);
}

describe('ruled table review evidence', () => {
  it('retains the source area outside recognized words and preserves adjacent prose', () => {
    const formula = { x: 110, y: 67, width: 65, height: 10 };
    const prose = { x: 24, y: 191, width: 124, height: 10 };
    const page: OcrPageResult = {
      status: 'success', pageNumber: 1, pageIndex: 0, pageType: 'scanned', width: 220, height: 240,
      geometryProvenance: 'pdf-user-space-v2', viewportTransform: [1, 0, 0, 1, 0, 0],
      lines: [{ id: 'line-formula', text: 'v = r', confidence: 0.9, bbox: formula, wordIds: [], pageIndex: 0 }],
      blocks: [
        { id: 'math-content', type: 'paragraph', text: 'v = r', bbox: formula, rect: formula },
        { id: 'other-content', type: 'paragraph', text: 'Adjacent paragraph stays visible.', bbox: prose, rect: prose },
      ],
    };
    const regions = rules(true);
    expect(regions).toHaveLength(1);
    expect(regions[0].x).toBeLessThan(18);
    expect(regions[0].width).toBeGreaterThan(178);
    const review = appendOcrRuledTableReview(page, regions);
    const [projected] = projectOcrToMarkdownDocument({
      documentFingerprint: 'ruled-fixture', createdAt: '2026-01-01T00:00:00Z',
      engineId: 'tesseract-js', profileId: 'default', pages: [review], diagnostics: [],
    }, { assetMode: 'zip' }).pages;
    expect(projected.cropCandidates).toContainEqual(expect.objectContaining({
      kind: 'complex-table', bbox: regions[0],
    }));
    expect(projected.markdown).toContain('Adjacent paragraph stays visible.');
    expect(projected.markdown.match(/v = r/g)).toHaveLength(1);
    expect(projected.markdown).not.toContain('|');
  });

  it('keeps a boxed equation without interior rulings out of table review', () => {
    expect(rules(false)).toEqual([]);
  });
});
