import { OPS, type PDFPageProxy } from 'pdfjs-dist';
import { readNativePageResource } from './nativePageRead';
import { readNativePageOperators } from './nativePageOperators';
import type { NativeOperatorPolicy } from './nativePageOperators';
import { buildSourceScene, projectSourceScene, type SceneRect, type SourceScene, type SourceSceneInput } from '../cad-geometry/sourceScene';
import { getCachedNativeEvidence, rememberNativeEvidence } from './nativeEvidenceCache';
import { nativeSceneWeight } from './nativeSceneWeight';
import type { AffineMatrix2D } from '../cad-geometry/types';

function extract(input: SourceSceneInput, signal: AbortSignal): Promise<SourceScene> {
  if (typeof Worker === 'undefined') return Promise.resolve(buildSourceScene(input));
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('../cad-geometry/sourceScene.worker.ts', import.meta.url), { type: 'module' });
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


type SceneOperatorEvidence = { readonly page:PDFPageProxy; readonly policy:NativeOperatorPolicy; readonly operators:Awaited<ReturnType<PDFPageProxy['getOperatorList']>> };

/** Existing CAD worker and parser, shared at the document evidence boundary.
 * One whole-page interpretation is shared across region queries; derived
 * projections are not retained separately. Text and scene retention share
 * one configurable budget. The worker owns its lifetime, not a consumer.
 */
export function readNativeSourceScene(
  page: PDFPageProxy, region: SceneRect | undefined, regionPolicy: 'contained' | undefined,
  signal: AbortSignal, evidence?:SceneOperatorEvidence,
): Promise<SourceScene> {
  signal.throwIfAborted();
  if(page.destroyed)throw new Error('PDF page was destroyed.');
  const viewport = page.getViewport({ scale: 1 });
  const pageKey='scene-page:'+JSON.stringify([viewport.width,viewport.height,viewport.transform]);
  const regionKey='scene-region:'+JSON.stringify([pageKey,region?[region.x,region.y,region.width,region.height]:null,regionPolicy??null]);
  return readNativePageResource(page,regionKey,async()=>{
    const cached=getCachedNativeEvidence<SourceScene>(page,pageKey);
    const full=cached??await readNativePageResource(page,pageKey,async()=>{
      const work=new AbortController();
      try{
        const ops=evidence?.page===page&&evidence.policy==='no-annotations'
          ?evidence.operators:await readNativePageOperators(page,'no-annotations',work.signal);
        const scene=await extract({
          operatorList:{fnArray:ops.fnArray,argsArray:ops.argsArray,ops:{...OPS}},
          pageNumber:page.pageNumber,width:viewport.width,height:viewport.height,
          viewportTransform:viewport.transform as AffineMatrix2D,
        },work.signal);
        if(!page.destroyed)rememberNativeEvidence(page,pageKey,scene,nativeSceneWeight(scene));
        return scene;
      }finally{work.abort();}
    });
    return region||regionPolicy?projectSourceScene(full,region,regionPolicy):full;
  },signal);
}
