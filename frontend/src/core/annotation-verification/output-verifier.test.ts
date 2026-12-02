import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyProfessionalCalloutOutput } from './output-verifier';
import { PdfRendererAdapter } from '../../adapters/pdf-renderer/PdfRendererAdapter';
import { buildVectorCalloutPlan } from '../macro/psIsonote/professional/vectorCalloutPlan';

function installDocument(textItems: string[], numPages = 1) {
  const cleanup = vi.fn();
  const release = vi.fn().mockResolvedValue(undefined);

  const getPage = vi.fn().mockImplementation(async pageNumber => ({ cleanup, pageNumber }));
  vi.spyOn(PdfRendererAdapter, 'acquireDocument').mockResolvedValue({
    doc: {
      numPages,
      getPage,
    } as never,
    release,
    cacheKey: 'mock',
  });

  vi.spyOn(PdfRendererAdapter, 'getPageTextItems').mockResolvedValue(
    textItems.map((text, index) => ({
      id: String(index),
      text,
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      fontSize: 10,
    })),
  );

  return { cleanup, release, getPage };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Output Verifier (professional callout write boundary)', () => {
  it('verifies visible callout text without requiring a marker written by a later recipe step', async () => {
    const plan = buildVectorCalloutPlan(
      'occ-99',
      'PS-555',
      'Valve Check',
      ':/PS-555 Valve Check',
      'HIGH',
      { x: 10, y: 10 },
      { x: 50, y: 50, width: 150 },
    );
    const { cleanup, release } = installDocument([
      'Tag: Valve Check',
      'ISO Note: :/PS-555 Valve Check',
    ]);

    const report = await verifyProfessionalCalloutOutput(
      new Uint8Array([1, 2, 3]),
      [plan],
      [1],
    );

    expect(report.passed).toBe(true);
    expect(report.verifiedCount).toBe(1);
    expect(report.missingMarkerErrors).toEqual([]);
    expect(report.missingTextErrors).toEqual([]);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('fails when the written callout is missing searchable visible text', async () => {
    const plan = buildVectorCalloutPlan(
      'occ-100',
      'PS-556',
      'Guide Check',
      ':/PS-556 Guide Check',
      'HIGH',
      { x: 10, y: 10 },
      { x: 50, y: 50, width: 150 },
    );
    installDocument(['Unrelated page text']);

    const report = await verifyProfessionalCalloutOutput(
      new Uint8Array([4, 5, 6]),
      [plan],
      [1],
    );

    expect(report.passed).toBe(false);
    expect(report.verifiedCount).toBe(0);
    expect(report.missingTextErrors).toHaveLength(1);
  });
  it('only reads the written page, even for a 158-page PDF', async () => {
    const plan = buildVectorCalloutPlan('occ-large', 'PS-111042.5', 'REST', 'REST(5kN)',
      'HIGH', { x: 10, y: 10 }, { x: 50, y: 50, width: 150 });
    const { getPage, cleanup } = installDocument(['Tag: REST', 'ISO Note: REST(5kN)'], 158);
    const report = await verifyProfessionalCalloutOutput(new Uint8Array([1]), [plan], [49, 49]);
    expect(report).toMatchObject({ passed: true, verifiedCount: 1 });
    expect(getPage).toHaveBeenCalledExactlyOnceWith(49);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('does not accept the tag and note coming from different written pages', async () => {
    const plan = buildVectorCalloutPlan('occ-cross', 'PS-555', 'REST', 'REST(5kN)',
      'HIGH', { x: 10, y: 10 }, { x: 50, y: 50, width: 150 });
    const { getPage } = installDocument([], 158);
    const item = (text: string) => ({ id: 'text', text, x: 0, y: 0, width: 1, height: 1, fontSize: 10 });
    vi.mocked(PdfRendererAdapter.getPageTextItems).mockImplementation(async page => [
      item(page.pageNumber === 49 ? 'Tag: REST' : 'ISO Note: REST(5kN)'),
    ]);
    const report = await verifyProfessionalCalloutOutput(new Uint8Array([1]), [plan], [49, 77]);
    expect(report).toMatchObject({ passed: false, verifiedCount: 0 });
    expect(report.missingTextErrors).toEqual([
      expect.stringContaining('PDF page 49'), expect.stringContaining('PDF page 77'),
    ]);
    expect(getPage.mock.calls).toEqual([[49], [77]]);
  });

  it('rejects an out-of-range write scope without reading any page', async () => {
    const { getPage, release } = installDocument([], 158);
    await expect(verifyProfessionalCalloutOutput(new Uint8Array([1]), [], [49, 159]))
      .rejects.toThrow('Invalid written page 159');
    expect(getPage).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

});
