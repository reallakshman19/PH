import { describe, expect, it } from 'vitest';
import { OCR_EXECUTION_PRESETS, createOcrExecutionPolicy } from '../ocrExecutionPolicy';
import { createOcrRegion, type OcrRegion } from '../ocrRegionModel';
import { planOcrArea, planOcrPage, planRuledTableArea } from '../ocrAreaProcessing';

const bbox = { x: 72, y: 120, width: 240, height: 84 };
const pagePolicy = createOcrExecutionPolicy({
  ...OCR_EXECUTION_PRESETS.high,
  preprocessing: { mode: 'contrast' },
  languageHints: ['eng'],
});

function area(input: Partial<OcrRegion> = {}) {
  return createOcrRegion({ id: 'area', documentFingerprint: 'doc', pageIndex: 0, bbox, mode: 'text', ...input });
}

describe('OCR plans for mixed pages', () => {
  it('resolves independent paragraph, original-grid table, and symbol-preserving equation plans', () => {
    const page = planOcrPage(pagePolicy);
    const paragraph = area({ imageCleanup: 'faint' });
    const text = planOcrArea(paragraph, pagePolicy, 'clean-scan');
    const table = planRuledTableArea(area({ mode: 'table', imageCleanup: 'faint' }), pagePolicy, 'clean-scan');
    const equation = planOcrArea(area({ mode: 'review', exportMark: 'equation' }), pagePolicy, 'clean-scan');

    expect(page.raster.preprocessing.mode).toBe('contrast');
    expect(text.raster.preprocessing).toMatchObject({ mode: 'sauvola', sauvolaWindowRadius: 35 });
    expect(table.raster.preprocessing).toEqual({ mode: 'none' });
    expect(table.cellPreprocessing).toEqual(text.raster.preprocessing);
    expect(equation.raster.preprocessing).toEqual({ mode: 'none' });
    expect(equation.recognition.domainLexicon).toBe('none');
    expect(page.recognition.domainLexicon).toBe('engineering');
    expect(planOcrPage(pagePolicy)).toEqual(page);
  });

  it('uses the same table-cell treatment when reusing a rectangle marked as an equation', () => {
    const table = area({ mode: 'table', imageCleanup: 'faint' });
    const reused = area({ mode: 'review', exportMark: 'equation', imageCleanup: 'faint' });

    expect(planRuledTableArea(reused, pagePolicy, 'clean-scan'))
      .toEqual(planRuledTableArea(table, pagePolicy, 'clean-scan'));
  });

  it('keeps grayscale for a faint equation and reuses explicit page settings for the same rectangle', () => {
    const equation = area({ mode: 'review', exportMark: 'equation', imageCleanup: 'faint' });
    const faint = planOcrArea(equation, pagePolicy, 'clean-scan');
    expect(faint.raster.preprocessing.mode).toBe('contrast');
    const page = planOcrPage(pagePolicy);
    const reuse = planOcrArea({ ...equation, imageCleanup: 'page-settings' }, pagePolicy, 'clean-scan');
    expect(reuse.raster).toEqual(page.raster);
    expect(reuse.recognition).toEqual(page.recognition);
  });

  it('uses engineering corrections for metadata without changing the text profile or page override', () => {
    const policy = createOcrExecutionPolicy({ preset: 'fast', languageHints: ['eng', 'deu'] });
    const metadata = area({ mode: 'metadata' });

    expect(planOcrArea(metadata, policy, 'clean-scan')).toMatchObject({
      profileId: 'engineering-drawing',
      recognition: { domainLexicon: 'engineering', multiPass: true, languageHints: ['eng', 'deu'] },
    });
    expect(planOcrArea(area(), policy, 'clean-scan').recognition.domainLexicon).toBe('general');
    expect(planOcrArea({ ...metadata, imageCleanup: 'page-settings' }, policy, 'clean-scan').recognition)
      .toEqual(planOcrPage(policy).recognition);
  });
});
