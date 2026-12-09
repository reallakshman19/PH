import { readPageTextItems } from './pageTextContentCache';
import { readNativePageResource } from '@/core/document-source/nativePageRead';
import { convertTextContentToOcrPageResult } from '@/core/ocr/ocrPdfSourceBridge';
import { contentFromOcrPage } from '@/core/engineering-canvas/ocrCanvasBridge';
import { cadPathSha256 } from '@/core/cad-geometry/cadProjectCodec';
import { editsForCadPreview } from '@/core/cad-modeling/cadProjectEditsStore';
import { AnnotationMode, OPS, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import type { AffineMatrix2D } from '@/core/cad-geometry/types';
import { buildSourceScene, type SceneRect, type SourceScene, type SourceSceneInput } from '@/core/cad-geometry/sourceScene';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { publishSourceScene, type SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';
import { usePdfStore } from '@/core/session/pdfStore';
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

async function nativeContentForPage(page:PDFPageProxy,scene:SourceScene,owner:DocumentMutationOwner,signal:AbortSignal){
  const viewport=page.getViewport({scale:1});
  const viewportTransform=viewport.transform as AffineMatrix2D;
  try{
    const items=await readPageTextItems(page,signal,'read Canvas text from shared PDF cache');
    const result=convertTextContentToOcrPageResult({pageIndex:page.pageNumber-1,width:viewport.width,height:viewport.height,
      viewportTransform,items:items.flatMap(item=>'str'in item?[item]:[])});
    return contentFromOcrPage(result,owner.session.documentKey??'',viewportTransform,scene.region);
  }catch(e){if(signal.aborted)throw e;return [];}
}

async function withCadPathEdits(preview: SourceScenePreview, wholePage=false, entries?:readonly import('@/core/cad-geometry/cadProjectCodec').CadPathEdit[]): Promise<SourceScenePreview> {
  const {owner,scene}=preview;
  const pending = (entries??editsForCadPreview(owner)).filter(edit => edit.pageNumber === scene.pageNumber);
  const paths = pending.length ? new Map(scene.paths.map(path => [path.id, path])) : new Map();
  const verifiedPathHashes = new Map<string, string>();
  let withheldEdits = 0;
  await Promise.all(pending.map(async edit => {
    if (edit.native) return; // Authored geometry is restored directly, not matched to PDF paths.
    const path = paths.get(edit.pathId);
    if (!path) { if (wholePage) withheldEdits++; return; }
    const hash = await cadPathSha256(path);
    if (hash === edit.pathSha256) verifiedPathHashes.set(edit.pathId, hash);
    else withheldEdits++;
  }));
  return {...preview,verifiedPathHashes,withheldEdits};
}

let latest: AbortController | undefined;

/** Builds a preview without writing a PDF annotation, project revision, or pipe model. */
export async function openSourceCadPreview(
  document: PDFDocumentProxy, page: PDFPageProxy, owner: DocumentMutationOwner, region?: SceneRect, layer?: string,
): Promise<SourceScene | null> {
  const session = useSessionStore.getState();
  const renderingSource = () => {
    const { pdfDoc, pdfRenderBasis: basis } = usePdfStore.getState();
    return document === pdfDoc && basis?.documentKey === owner.session.documentKey
      && basis?.workingBytes === owner.session.workingBytes && basis?.sessionGeneration === owner.generation;
  };
  const unchanged = () => renderingSource() && isDocumentMutationOwnerCurrent(owner) &&
    useSessionStore.getState().viewState.currentPage === session.viewState.currentPage;
  if (!isDocumentMutationOwnerCurrent(owner)) return null;
  if (!renderingSource()) throw new Error('Wait for the current PDF revision to finish loading before opening CAD Shapes.');
  latest?.abort();
  const request = new AbortController();
  latest = request;
  const { signal } = request;
  try {
    const viewport = page.getViewport({ scale: 1 });
    const ops = await readNativePageResource(page, 'operators:no-annotations', () => page.getOperatorList({ annotationMode: AnnotationMode.DISABLE }), signal);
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
    if (signal.aborted || !unchanged()) return null;
    const nativeContent=await nativeContentForPage(page,scene,owner,signal);
    const preview=await withCadPathEdits({
      id:crypto.randomUUID(),scene,reference,owner,layer,verifiedPathHashes:new Map(),withheldEdits:0,
      nativeContent,viewportTransform:viewport.transform as AffineMatrix2D,fullPageReference:true,
    },!region);
    if (signal.aborted || !unchanged() || !publishSourceScene(preview)) return null;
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

/** Guided preview is isolated from the global Canvas, normal PDF navigation, and CAD edits. */
export async function readGuidedSourceCadPreview(
  page: PDFPageProxy, owner: DocumentMutationOwner, region: SceneRect, reference: ImageData, signal: AbortSignal,
): Promise<import('@/core/cad-modeling/sourceSceneStore').SourceScenePreview | null> {
  if (signal.aborted || !isDocumentMutationOwnerCurrent(owner)) return null;
  const viewport = page.getViewport({ scale: 1 });
  const ops = await readNativePageResource(page, 'operators:no-annotations', () => page.getOperatorList({ annotationMode: AnnotationMode.DISABLE }), signal);
  if (signal.aborted || !isDocumentMutationOwnerCurrent(owner)) return null;
  const scene = await extract({
    operatorList: { fnArray: ops.fnArray, argsArray: ops.argsArray, ops: { ...OPS } },
    pageNumber: page.pageNumber, width: viewport.width, height: viewport.height,
    viewportTransform: viewport.transform as AffineMatrix2D, region, regionPolicy: 'contained',
  }, signal);
  if (signal.aborted || !isDocumentMutationOwnerCurrent(owner)) return null;
  const nativeContent=await nativeContentForPage(page,scene,owner,signal);
  if(signal.aborted||!isDocumentMutationOwnerCurrent(owner))return null;
  return { id: crypto.randomUUID(), scene, reference, owner, verifiedPathHashes: new Map(), withheldEdits: 0,nativeContent,viewportTransform:viewport.transform as AffineMatrix2D };
}

/** Native CAD editing within Engineering V3. Reuse the same editable preview and existing
 * project edits, without opening a different global workspace or changing the PDF page. */
export async function readEngineeringNativeCadPreview(
  page:PDFPageProxy,owner:DocumentMutationOwner,region:import('@/core/engineering-workspace/sourceRegions').SourceRegion,
  reference:ImageData,signal:AbortSignal,entries?:readonly import('@/core/cad-geometry/cadProjectCodec').CadPathEdit[],
):Promise<SourceScenePreview|null>{
  const preview=await readGuidedSourceCadPreview(page,owner,region.rect,reference,signal);
  if(!preview)return null;
  return prepareEngineeringNativeCadPreview(preview,region,signal,entries);
}

/** Reuse a contained scene already read by Source Regions; verify V3 edits
 * against its actual source before presenting the editable tools. */
export async function prepareEngineeringNativeCadPreview(
  preview:SourceScenePreview,region:import('@/core/engineering-workspace/sourceRegions').SourceRegion,
  signal:AbortSignal,entries?:readonly import('@/core/cad-geometry/cadProjectCodec').CadPathEdit[],
):Promise<SourceScenePreview|null>{
  if(signal.aborted||!isDocumentMutationOwnerCurrent(preview.owner))return null;
  const rect=region.rect,whole=rect.x===0&&rect.y===0&&rect.width===preview.scene.width&&rect.height===preview.scene.height;
  const editable=await withCadPathEdits({...preview,sourceRegion:whole?undefined:region,fullPageReference:true,independentPage:true},whole,entries);
  return signal.aborted||!isDocumentMutationOwnerCurrent(preview.owner)?null:editable;
}
