import { afterEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import {
  rasterizeForOcrWithOptionalWorker,
  rasterizeRegionForOcrWithOptionalWorker,
} from '../ocrWorkerRasterBridge';
import { OcrRasterWorkerClient, type OcrRasterWorkerLike } from '../workers/ocrRasterWorkerClient';
import { createOcrRasterWorkerMessageHandler } from '../workers/ocrRasterWorkerEntrypoint';
import type { OcrRasterWorkerRequest, OcrRasterWorkerResponse } from '../workers/ocrRasterWorkerTypes';
import { convertTextContentToOcrPageResult } from '../ocrPdfSourceBridge';
import { tesseractBboxToPdfRect } from '../engines/tesseractJsEngine';

function createInProcessRasterWorkerFactory(): () => OcrRasterWorkerLike {
  return () => {
    const listeners = new Map<'message' | 'error', Set<(event: MessageEvent | ErrorEvent) => void>>();
    const handler = createOcrRasterWorkerMessageHandler({
      postMessage: (response: OcrRasterWorkerResponse) => {
        const event = { data: response } as MessageEvent;
        for (const listener of listeners.get('message') ?? []) {
          listener(event);
        }
      },
    });

    return {
      postMessage(message: OcrRasterWorkerRequest) {
        void handler(message);
      },
      terminate() {
        listeners.clear();
      },
      addEventListener(type, listener) {
        const set = listeners.get(type) ?? new Set();
        set.add(listener);
        listeners.set(type, set);
      },
      removeEventListener(type, listener) {
        listeners.get(type)?.delete(listener);
      },
    };
  };
}

function installDeterministicCanvasMock() {
  const pixelStore = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
  const drawCalls: Array<{
    sx: number;
    sy: number;
    sw: number;
    sh: number;
    dx: number;
    dy: number;
    dw: number;
    dh: number;
  }> = [];

  const createMock2dContext = (canvasEl: HTMLCanvasElement) => {
    const ensureBuffer = (): Uint8ClampedArray => {
      const w = Math.max(1, canvasEl.width || 1);
      const h = Math.max(1, canvasEl.height || 1);
      const existing = pixelStore.get(canvasEl);
      if (existing && existing.length === w * h * 4) {
        return existing;
      }
      const buf = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const idx = (y * w + x) * 4;
          const inStroke =
            x >= Math.floor(w * 0.2) && x <= Math.ceil(w * 0.6)
            && y >= Math.floor(h * 0.25) && y <= Math.ceil(h * 0.55);
          const lum = inStroke ? 55 : 215;
          buf[idx] = lum;
          buf[idx + 1] = lum;
          buf[idx + 2] = lum;
          buf[idx + 3] = 255;
        }
      }
      pixelStore.set(canvasEl, buf);
      return buf;
    };

    const ctx = {
      canvas: canvasEl,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      font: '10px sans-serif',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save() {},
      restore() {},
      scale() {},
      rotate() {},
      translate() {},
      transform() {},
      setTransform() {},
      resetTransform() {},
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      setLineDash() {},
      getLineDash: () => [],
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      bezierCurveTo() {},
      quadraticCurveTo() {},
      arc() {},
      ellipse() {},
      clip() {},
      fill() {},
      stroke() {},
      rect() {},
      measureText: (t: string) => ({ width: t.length * 6 }),
      fillText() {},
      strokeText() {},
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
        colorSpace: 'srgb' as const,
      }),
      drawImage(
        source: HTMLCanvasElement,
        sx = 0,
        sy = 0,
        sw = source.width,
        sh = source.height,
        dx = 0,
        dy = 0,
        dw = canvasEl.width,
        dh = canvasEl.height,
      ) {
        drawCalls.push({ sx, sy, sw, sh, dx, dy, dw, dh });
        const srcBuf = pixelStore.get(source);
        const dstW = Math.max(1, canvasEl.width || 1);
        const dstH = Math.max(1, canvasEl.height || 1);
        const dstBuf = new Uint8ClampedArray(dstW * dstH * 4);
        if (srcBuf) {
          const srcW = Math.max(1, source.width || 1);
          const srcH = Math.max(1, source.height || 1);
          for (let y = 0; y < dstH; y += 1) {
            const srcY = Math.min(srcH - 1, Math.max(0, Math.floor(sy + (y / dstH) * sh)));
            for (let x = 0; x < dstW; x += 1) {
              const srcX = Math.min(srcW - 1, Math.max(0, Math.floor(sx + (x / dstW) * sw)));
              const sIdx = (srcY * srcW + srcX) * 4;
              const dIdx = (y * dstW + x) * 4;
              dstBuf[dIdx] = srcBuf[sIdx]!;
              dstBuf[dIdx + 1] = srcBuf[sIdx + 1]!;
              dstBuf[dIdx + 2] = srcBuf[sIdx + 2]!;
              dstBuf[dIdx + 3] = srcBuf[sIdx + 3]!;
            }
          }
        }
        pixelStore.set(canvasEl, dstBuf);
      },
      getImageData: (_x: number, _y: number, w: number, h: number) => {
        const buf = ensureBuffer();
        return {
          width: w,
          height: h,
          data: new Uint8ClampedArray(buf.slice(0, w * h * 4)),
          colorSpace: 'srgb' as const,
        };
      },
      putImageData: (imgData: ImageData) => {
        pixelStore.set(canvasEl, new Uint8ClampedArray(imgData.data));
      },
    };
    return ctx as unknown as CanvasRenderingContext2D;
  };

  if (typeof globalThis.Path2D === 'undefined') {
    vi.stubGlobal(
      'Path2D',
      class MockPath2D {
        moveTo() {}
        lineTo() {}
        bezierCurveTo() {}
        quadraticCurveTo() {}
        rect() {}
        closePath() {}
        addPath() {}
      },
    );
  }

  const origCreateElement = document.createElement.bind(document);
  const createElementSpy = vi
    .spyOn(document, 'createElement')
    .mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'canvas') {
        const canvasEl = el as HTMLCanvasElement;
        canvasEl.getContext = ((contextId: string) =>
          contextId === '2d' ? createMock2dContext(canvasEl) : null) as typeof canvasEl.getContext;
        canvasEl.toBlob = ((callback: BlobCallback) => {
          const buf = pixelStore.get(canvasEl) ?? new Uint8ClampedArray(4);
          const header = new Uint8Array([
            (canvasEl.width >> 8) & 0xff,
            canvasEl.width & 0xff,
            (canvasEl.height >> 8) & 0xff,
            canvasEl.height & 0xff,
          ]);
          const combined = new Uint8Array(header.length + buf.length);
          combined.set(header, 0);
          combined.set(buf, header.length);
          callback(new Blob([combined], { type: 'image/png' }));
        }) as typeof canvasEl.toBlob;
      }
      return el;
    }) as typeof document.createElement);

  return {
    drawCalls,
    cleanup() {
      createElementSpy.mockRestore();
      vi.unstubAllGlobals();
    },
  };
}

async function createPhase3FixturePdfBytes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // Page 0: native born-digital text regression page (unrotated)
  const nativePage = doc.addPage([500, 700]);
  nativePage.drawText('Native text regression line one.', { x: 50, y: 620, size: 14, font });
  nativePage.drawText('Native text regression line two.', { x: 50, y: 590, size: 14, font });

  // Page 1: rotated 90 deg CW with offset CropBox [30, 40, 170, 240] and graphic block (scan-like)
  const rotPage = doc.addPage([200, 280]);
  rotPage.setCropBox(30, 40, 140, 200);
  rotPage.setRotation(degrees(90));
  rotPage.drawRectangle({
    x: 50,
    y: 80,
    width: 70,
    height: 50,
    color: rgb(0.2, 0.2, 0.2),
  });

  return doc.save();
}

describe('Phase 3 raster path parity, crop geometry, cancellation, and native regression', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('produces identical preprocessed full-page and rotated-CropBox crop bytes and transforms on both main and worker raster paths', async () => {
    const canvasMock = installDeterministicCanvasMock();
    try {
      const pdfBytes = await createPhase3FixturePdfBytes();
      const workerClient = new OcrRasterWorkerClient({
        workerFactory: createInProcessRasterWorkerFactory(),
      });

      try {
        for (const mode of ['none', 'contrast', 'sauvola', 'unsharp-sauvola'] as const) {
          const preprocessing = { mode };
          const mainPages = await rasterizeForOcrWithOptionalWorker({
            pdfBytes,
            pageIndexes: [1],
            scale: 1,
            maxCanvasPixels: 16_000_000,
            preprocessing,
            useWorker: false,
          });
          const workerPages = await rasterizeForOcrWithOptionalWorker({
            pdfBytes,
            pageIndexes: [1],
            scale: 1,
            maxCanvasPixels: 16_000_000,
            preprocessing,
            useWorker: true,
            workerClient,
          });

          expect(workerPages).toHaveLength(1);
          expect(workerPages[0]!.width).toBe(mainPages[0]!.width);
          expect(workerPages[0]!.height).toBe(mainPages[0]!.height);
          expect(workerPages[0]!.pixelToPdfTransform).toEqual(mainPages[0]!.pixelToPdfTransform);
          expect(workerPages[0]!.viewportTransform).toEqual(mainPages[0]!.viewportTransform);
          expect(Buffer.from(workerPages[0]!.imageBytes).equals(Buffer.from(mainPages[0]!.imageBytes))).toBe(true);
        }

        // Crop parity on rotated CropBox page with unsharp-sauvola preprocessing
        const region = { x: 50, y: 80, width: 70, height: 50 };
        const mainRegion = await rasterizeRegionForOcrWithOptionalWorker({
          pdfBytes,
          pageIndex: 1,
          region,
          scale: 1.5,
          maxCanvasPixels: 16_000_000,
          preprocessing: { mode: 'unsharp-sauvola' },
          useWorker: false,
        });
        const workerRegion = await rasterizeRegionForOcrWithOptionalWorker({
          pdfBytes,
          pageIndex: 1,
          region,
          scale: 1.5,
          maxCanvasPixels: 16_000_000,
          preprocessing: { mode: 'unsharp-sauvola' },
          useWorker: true,
          workerClient,
        });

        expect(workerRegion.width).toBe(mainRegion.width);
        expect(workerRegion.height).toBe(mainRegion.height);
        expect(workerRegion.rasterWidth).toBe(mainRegion.rasterWidth);
        expect(workerRegion.rasterHeight).toBe(mainRegion.rasterHeight);
        expect(workerRegion.region).toEqual(region);
        expect(workerRegion.pixelToPdfTransform).toEqual(mainRegion.pixelToPdfTransform);
        expect(workerRegion.viewportTransform).toEqual(mainRegion.viewportTransform);
        expect(Buffer.from(workerRegion.imageBytes).equals(Buffer.from(mainRegion.imageBytes))).toBe(true);

        // Verify crop raster-to-PDF inverse transform recovers exact region bounds
        const mappedBack = tesseractBboxToPdfRect(
          {
            x0: 0,
            y0: 0,
            x1: workerRegion.rasterWidth ?? workerRegion.width,
            y1: workerRegion.rasterHeight ?? workerRegion.height,
          },
          workerRegion,
          { x: 0, y: 0, width: 1, height: 1 },
        );
        expect(mappedBack.x).toBeCloseTo(region.x, 0);
        expect(mappedBack.y).toBeCloseTo(region.y, 0);
        expect(mappedBack.width).toBeCloseTo(region.width, 0);
        expect(mappedBack.height).toBeCloseTo(region.height, 0);
      } finally {
        workerClient.dispose();
      }
    } finally {
      canvasMock.cleanup();
    }
  }, 20_000);

  it('passes native text without raster bytes through both main and worker paths', async () => {
    const canvasMock = installDeterministicCanvasMock();
    const workerClient = new OcrRasterWorkerClient({ workerFactory: createInProcessRasterWorkerFactory() });
    try {
      const pdfBytes = await createPhase3FixturePdfBytes();
      const options = { pdfBytes, pageIndexes: [0, 1], scale: 1, maxCanvasPixels: 16_000_000 };
      const reference = await rasterizeForOcrWithOptionalWorker(options);
      const main = await rasterizeForOcrWithOptionalWorker({ ...options, skipNativePageRaster: true });
      const worker = await rasterizeForOcrWithOptionalWorker({ ...options, skipNativePageRaster: true, useWorker: true, workerClient });
      expect(worker).toEqual(main);
      expect(reference[0].imageBytes.byteLength).toBeGreaterThan(0);
      expect(main[0].imageBytes.byteLength).toBe(0);
      expect(main[0].nativePageResult?.words).toEqual(reference[0].nativePageResult?.words);
      expect(main[0].viewportTransform).toEqual(reference[0].viewportTransform);
      expect(main[1].imageBytes).toEqual(reference[1].imageBytes);
    } finally {
      workerClient.dispose();
      canvasMock.cleanup();
    }
  }, 20_000);

  it('aborts cleanly on both main and worker raster paths and keeps native-text pages invariant across preprocessing modes', async () => {
    const canvasMock = installDeterministicCanvasMock();
    try {
      const pdfBytes = await createPhase3FixturePdfBytes();
      const workerClient = new OcrRasterWorkerClient({
        workerFactory: createInProcessRasterWorkerFactory(),
      });

      try {
        const abortMain = new AbortController();
        abortMain.abort();
        await expect(
          rasterizeForOcrWithOptionalWorker({
            pdfBytes,
            pageIndexes: [1],
            scale: 2.5,
            maxCanvasPixels: 16_000_000,
            preprocessing: { mode: 'sauvola' },
            useWorker: false,
            signal: abortMain.signal,
          }),
        ).rejects.toThrow();

        const abortWorker = new AbortController();
        abortWorker.abort();
        await expect(
          rasterizeForOcrWithOptionalWorker({
            pdfBytes,
            pageIndexes: [1],
            scale: 2.5,
            maxCanvasPixels: 16_000_000,
            preprocessing: { mode: 'unsharp-sauvola' },
            useWorker: true,
            workerClient,
            signal: abortWorker.signal,
          }),
        ).rejects.toThrow();

        // Native-text regression fixture: born-digital page stays bornDigital & extracts exact native text regardless of preprocessing mode
        const nativeContrast = await rasterizeForOcrWithOptionalWorker({
          pdfBytes,
          pageIndexes: [0],
          scale: 2.5,
          maxCanvasPixels: 16_000_000,
          preprocessing: { mode: 'contrast' },
          useWorker: false,
        });
        const nativeSauvola = await rasterizeForOcrWithOptionalWorker({
          pdfBytes,
          pageIndexes: [0],
          scale: 4.1667,
          maxCanvasPixels: 16_000_000,
          preprocessing: { mode: 'unsharp-sauvola' },
          useWorker: true,
          workerClient,
        });

        expect(nativeContrast[0]!.embeddedTextLength ?? 0).toBeGreaterThan(0);
        expect(nativeSauvola[0]!.embeddedTextLength ?? 0).toBeGreaterThan(0);
        expect(nativeContrast[0]!.nativePageResult?.pageType).toBe('bornDigital');
        expect(nativeSauvola[0]!.nativePageResult?.pageType).toBe('bornDigital');
        expect(nativeSauvola[0]!.nativePageResult?.blocks.map((b) => b.text)).toEqual(
          nativeContrast[0]!.nativePageResult?.blocks.map((b) => b.text),
        );

        const directNative = convertTextContentToOcrPageResult({
          pageIndex: 0,
          width: 500,
          height: 700,
          viewportTransform: [1, 0, 0, -1, 0, 700],
          geometryProvenance: 'pdf-user-space-v2',
          items: [
            { str: 'Native text regression line one.', transform: [14, 0, 0, 14, 50, 620], width: 200, height: 14 },
          ],
        });
        expect(directNative.pageType).toBe('bornDigital');
        expect(directNative.words?.map((w) => w.text)).toEqual([
          'Native',
          'text',
          'regression',
          'line',
          'one.',
        ]);
      } finally {
        workerClient.dispose();
      }
    } finally {
      canvasMock.cleanup();
    }
  });
});
