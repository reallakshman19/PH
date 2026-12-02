import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultTesseractWorker } from '../engines/tesseractJsEngine';
import { OCR_ASSET_DIRECTORY, OCR_LANGUAGE_CODES } from '../engines/ocrAssetLayout';
import { SUPPORTED_OCR_LANGUAGES } from '../languages/ocrLanguageManager';

const { createWorker } = vi.hoisted(() => ({ createWorker: vi.fn() }));
vi.mock('tesseract.js', () => ({ createWorker }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('bundled OCR assets', () => {
  it('uses the bundled version for all selectable locales and the worker cache', async () => {
    expect(OCR_LANGUAGE_CODES).toEqual(SUPPORTED_OCR_LANGUAGES.map(({ code }) => code));
    vi.stubEnv('BASE_URL', '/Pdf-Hub/');
    createWorker.mockResolvedValueOnce({ terminate: vi.fn() });
    await createDefaultTesseractWorker('eng+deu');
    const [languages, , options] = createWorker.mock.calls[0];
    const root = new URL(`/Pdf-Hub/${OCR_ASSET_DIRECTORY}/`, location.href);
    expect(languages).toBe('eng+deu');
    expect(options).toMatchObject({
      workerPath: new URL('worker.min.js', root).href,
      corePath: new URL('core/', root).href,
      langPath: new URL('lang/', root).href,
      cachePath: OCR_ASSET_DIRECTORY,
      workerBlobURL: false,
    });
  });

  it('fails unsupported saved settings explicitly without contacting an asset server', async () => {
    await expect(createDefaultTesseractWorker('eng+unbundled')).rejects.toThrow('unbundled');
    expect(createWorker).not.toHaveBeenCalled();
  });

  it('bounds stalled startup, discards any late worker, and allows a clean retry', async () => {
    vi.useFakeTimers();
    const late = { terminate: vi.fn().mockResolvedValue(undefined) };
    let finishStartup: (value: typeof late) => void = () => undefined;
    createWorker.mockImplementationOnce(() => new Promise<typeof late>((resolve) => {
      finishStartup = resolve;
    }));
    const failed = expect(createDefaultTesseractWorker('eng')).rejects.toThrow(/Timed out loading/);
    // Let the real module boundary resolve before advancing the timer.
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(30_000);
    await failed;
    finishStartup(late);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.terminate).toHaveBeenCalledOnce();
    const newWorker = { terminate: vi.fn() };
    createWorker.mockResolvedValueOnce(newWorker);
    await expect(createDefaultTesseractWorker('eng')).resolves.toBe(newWorker);
  });
});
