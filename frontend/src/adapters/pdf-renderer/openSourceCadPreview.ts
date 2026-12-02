import { AnnotationMode, OPS, type PDFPageProxy } from 'pdfjs-dist';
import type { AffineMatrix2D } from '@/core/cad-geometry/types';
import { buildSourceScene, type SceneRect, type SourceScene, type SourceSceneInput } from '@/core/cad-geometry/sourceScene';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { publishSourceScene } from '@/core/cad-modeling/sourceSceneStore';
import { useSessionStore } from '@/core/session/store';
import { useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import { PdfRendererAdapter } from './PdfRendererAdapter';

function extract(input: SourceSceneInput, signal: AbortSignal): Promise<SourceScene> {
  if (typeof Worker === 'undefined') return Promise.resolve(buildSourceScene(input));
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('../../core/cad-geometry/sourceScene.worker.ts', import.meta.url), { type: 'module' });
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      worker.terminate();
      fn();
    };
    const abort = () => finish(() => reject(signal.reason));
    const timer = setTimeout(() => finish(() => reject(new Error('CAD path preview timed out. Try a smaller document.'))), 30000);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<{ scene?: SourceScene; error?: string }>) =>
      finish(() => data.scene ? resolve(data.scene) : reject(new Error(data.error ?? 'CAD path extraction failed.')));
    worker.onerror = () => finish(() => reject(new Error('CAD preview worker could not run.')));
    try { worker.postMessage(input); }
    catch (error) { finish(() => reject(error)); }
  });
}

let latest: AbortController | undefined;

/** Builds a preview without writing a PDF annotation, project revision, or pipe model. */
export async function openSourceCadPreview(
  page: PDFPageProxy, owner: DocumentMutationOwner, region?: SceneRect, layer?: string,
): Promise<SourceScene | null> {
  const session = useSessionStore.getState();
  const unchanged = () => isDocumentMutationOwnerCurrent(owner) &&
    useSessionStore.getState().viewState.currentPage === session.viewState.currentPage;
  if (!unchanged()) return null;
  latest?.abort();
  const request = new AbortController();
  latest = request;
  const { signal } = request;
  try {
    const viewport = page.getViewport({ scale: 1 });
    const ops = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
    if (signal.aborted || !unchanged()) return null;
    const [scene, reference] = await Promise.all([
      extract({
        operatorList: { fnArray: ops.fnArray, argsArray: ops.argsArray, ops: { ...OPS } },
        pageNumber: page.pageNumber, width: viewport.width, height: viewport.height,
        viewportTransform: viewport.transform as AffineMatrix2D, region,
      }, signal),
      PdfRendererAdapter.rasterizePageRegion(page, {
        scale: Math.min(1.5, 2400 / Math.max(viewport.width, viewport.height)), signal,
      }),
    ]);
    if (signal.aborted || !unchanged() || !publishSourceScene({ id: crypto.randomUUID(), scene, reference, owner, layer })) return null;
    if (page.pageNumber !== session.viewState.currentPage) useSessionStore.getState().setPage(page.pageNumber);
    useCanvasPresentation.getState().openSourceScene();
    return scene;
  } catch (error) {
    if (signal.aborted || !unchanged()) return null;
    request.abort();
    throw error;
  } finally {
    if (latest === request) latest = undefined;
  }
}
