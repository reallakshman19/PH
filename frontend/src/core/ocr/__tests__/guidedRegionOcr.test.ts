import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import type { DocumentMutationOwner } from '@/core/session/mutationOwner';
import { reviewGuidedOcrRegion, type GuidedRegionOcrSettings } from '../guidedRegionOcr';
import { createOcrExecutionPolicy } from '../ocrExecutionPolicy';
import { convertTextContentToOcrPageResult } from '../ocrPdfSourceBridge';
import { rasterizePdfPageForOcr } from '../pdfPageRasterizer';
import { getOcrProfile } from '../ocrProfiles';
import { createOcrRegionResult } from '../ocrRegionModel';
import { runOcrRegion } from '../ocrRegionRunner';

vi.mock('@/core/session/mutationOwner', () => ({
  isDocumentMutationOwnerCurrent: () => true,
}));

vi.mock('../pdfPageRasterizer', async importOriginal => ({
  ...await importOriginal<typeof import('../pdfPageRasterizer')>(),
  rasterizePdfPageForOcr: vi.fn(),
}));

vi.mock('../ocrRegionRunner', async importOriginal => ({
  ...await importOriginal<typeof import('../ocrRegionRunner')>(),
  runOcrRegion: vi.fn(),
}));

const documentFingerprint = 'doc-A';
const owner = { session: { documentKey: documentFingerprint } } as DocumentMutationOwner;
const region: SourceRegion = {
  id: 'region-12345678-1234-1234-1234-123456789abc',
  name: 'Equation notes',
  pageNumber: 1,
  rect: { x: 20, y: 30, width: 110, height: 100 },
  view: 'unknown', scale: 'unknown', lines: 'unknown',
  ocrProfile: 'clean-text',
  imageCleanup: 'page-settings',
};
const viewport = {
  width: 200, height: 200, transform: [1, 0, 0, -1, 0, 200],
  convertToPdfPoint: (x: number, y: number) => [x, 200 - y],
};
const nativeItem = {
  str: 'STALE', transform: [12, 0, 0, 12, 40, 130], width: 45, height: 12,
};
const getTextContent = vi.fn(async () => ({ items: [nativeItem] }));
const page = {
  pageNumber: 1,
  getViewport: () => viewport,
  getTextContent,
  getOperatorList: vi.fn(async () => ({ fnArray: [] })),
} as unknown as PDFPageProxy;
const policy = createOcrExecutionPolicy({ preset: 'balanced' });
const settings: GuidedRegionOcrSettings = { policy, profileId: 'clean-scan', engineId: 'tesseract-js' };

function review(overrides: Partial<GuidedRegionOcrSettings>, cleanup = region.imageCleanup) {
  return reviewGuidedOcrRegion({
    document: {} as PDFDocumentProxy, owner, page, region: { ...region, imageCleanup: cleanup },
    settings: { ...settings, ...overrides }, signal: new AbortController().signal,
  });
}

describe('guided Source Region Force OCR', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(runOcrRegion).mockReset();
    vi.mocked(rasterizePdfPageForOcr).mockResolvedValue({
      pageIndex: 0, pageNumber: 1, imageBytes: Uint8Array.of(1),
      width: 110, height: 100, rasterWidth: 275, rasterHeight: 250,
      scale: 2.5, diagnostics: [],
    });
  });

  it.each([
    ['page profile', { profileId: 'force-ocr' }],
    ['page checkbox', { forceOcr: true }],
  ] as const)('skips the embedded text layer with the %s', async (_label, override) => {
    vi.mocked(runOcrRegion).mockImplementation(async ({ region: target }) => {
      const pageResult = convertTextContentToOcrPageResult({
        pageIndex: 0, width: 200, height: 200, viewportTransform: [1, 0, 0, -1, 0, 200],
        items: [{ ...nativeItem, str: 'CURRENT' }],
      });
      return {
        region: target,
        profile: getOcrProfile('clean-scan'),
        pageResult,
        regionResult: createOcrRegionResult({ region: target, pageResult }),
        documentResult: {
          documentFingerprint, engineId: 'tesseract-js', profileId: 'clean-scan',
          createdAt: new Date(0).toISOString(), pages: [pageResult], diagnostics: [],
        },
        diagnostics: [],
      };
    });

    const result = await review(override);

    expect(getTextContent).not.toHaveBeenCalled();
    expect(rasterizePdfPageForOcr).toHaveBeenCalledWith(expect.objectContaining({ forceOcr: true }));
    expect(runOcrRegion).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      kind: 'text', mode: 'ocr', nativeWords: [],
      words: [{ text: 'CURRENT' }],
      processing: { recognizerId: 'tesseract-js' },
    });
  });

  it('retains native crop text when raster rendering fails',async()=>{
    vi.mocked(rasterizePdfPageForOcr).mockRejectedValueOnce(new Error('Canvas allocation failed'));
    const result=await review({},'none');
    expect(result).toMatchObject({kind:'text',mode:'native',incomplete:true,words:[{text:'STALE'}]});
    expect(result.sourceImage.length).toBe(0);
    expect(result.warnings?.join(' ')).toContain('Canvas allocation failed');
    expect(runOcrRegion).not.toHaveBeenCalled();
  });

  it('reports a failed forced scan and still keeps native text on the ordinary path', async () => {
    vi.mocked(runOcrRegion).mockRejectedValue(new Error('OCR could not start'));

    await expect(review({ profileId: 'force-ocr' })).rejects.toThrow('OCR could not start');
    expect(getTextContent).not.toHaveBeenCalled();

    const ordinary = await review({ profileId: 'force-ocr' }, 'none');
    expect(ordinary).toMatchObject({
      kind: 'text', mode: 'native', words: [{ text: 'STALE' }],
      processing: { recognizerId: 'native-pdf' },
    });
    expect(runOcrRegion).toHaveBeenCalledTimes(1);
  });
});
