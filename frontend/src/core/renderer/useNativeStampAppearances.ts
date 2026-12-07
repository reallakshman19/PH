import { useEffect, useState } from 'react';
import { AnnotationMode, getDocument, type PDFDocumentProxy } from 'pdfjs-dist';
import { loadNativeClipboardSource } from '@/core/pdf-annotations/nativeClipboardSource';
import type { PdfAnnotation } from '@/core/annotations/types';
import { renderIsolatedNativeAppearances } from './nativeAppearanceFallback';
import { displayOptionalContent } from '@/adapters/pdf-renderer/displayOptionalContent';
import { error as logError } from '@/core/logger/service';

// The cache is scoped to a PDF.js document instance. It is never written into
// the PDF or any shared store, and falls out of scope with the document.
const documents = new WeakMap<PDFDocumentProxy, Map<string, Promise<Map<string, string>>>>();

async function sourcePageAppearances(
  doc: PDFDocumentProxy,
  pageNumber: number,
  requestedRefs: readonly string[],
): Promise<Map<string, string>> {
  let pages = documents.get(doc);
  if (!pages) { pages = new Map(); documents.set(doc, pages); }
  const cacheKey = `${pageNumber}:${[...requestedRefs].sort().join(',')}`;
  const existing = pages.get(cacheKey);
  if (existing) return existing;
  const request = (async () => {
    const page = await doc.getPage(pageNumber);
    try {
      const unit = page.getViewport({ scale: 1 });
      const scale = Math.min(2, Math.sqrt(12_000_000 / Math.max(1, unit.width * unit.height)));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Cannot render native annotation appearance.');
      const separate = new Map<string, HTMLCanvasElement>();
      await page.render({
        canvas, canvasContext: context, viewport, annotationMode: AnnotationMode.ENABLE,
        isEditing: true, annotationCanvasMap: separate,
        optionalContentConfigPromise: typeof doc.getOptionalContentConfig === 'function'
          ? displayOptionalContent(doc) : undefined,
      }).promise;
      const images = new Map<string, string>();
      for (const [ref, appearance] of separate) {
        if (appearance.width > 0 && appearance.height > 0) images.set(ref, appearance.toDataURL('image/png'));
      }
      // Never crop a stamp from a normal page-render canvas: the crop
      // includes original page graphics and overlapping annotations, making
      // a non-flattened annotation appear visually flattened.


      // PDF.js normally draws FreeText/Line AP into the page operator list,
      // not annotationCanvasMap. Rendering/cropping the normal PDF page is
      // incorrect: it includes CAD artwork and possibly overlapping APs.
      // Produce transparent, single-annotation previews on temporary blank
      // PDF pages instead. Imported Stamp images already captured above stay
      // on their existing fast path.
      const missing = requestedRefs.filter((ref) => !images.has(ref));
      if (missing.length > 0) {
        try {
          const isolated = await renderIsolatedNativeAppearances(doc, pageNumber, missing);
          for (const [ref, url] of isolated) images.set(ref, url);
        } catch (err) {
          // A source annotation stays selectable via the editor fallback,
          // but the absence of original artwork must be diagnosable.
          logError('annotation', 'Could not isolate native PDF appearances', {
            pageNumber, count: missing.length, error: String(err),
          });
        }
      }
      return images;
    } finally {
      page.cleanup();
    }
  })();
  pages.set(cacheKey, request);
  request.catch(() => { if (pages?.get(cacheKey) === request) pages.delete(cacheKey); });
  return request;
}

const nativeAppearanceTypes: ReadonlySet<PdfAnnotation['type']> = new Set([
  'textbox', 'callout', 'line', 'arrow', 'shape-rect', 'shape-ellipse', 'shape-cloud',
]);

export function isNativeAppearancePreviewCandidate(annotation: PdfAnnotation): boolean {
  return nativeAppearanceTypes.has(annotation.type)
    && annotation.data.nativeAppearanceImported === true
    && typeof annotation.data.nativeAppearanceRef === 'string'
    && Boolean(annotation.data.nativeAppearanceRect)
    && Boolean(annotation.data.nativeAppearanceBodyRect);
}

export type NativeAppearancePreviewState = 'loading' | 'ready' | 'unavailable';

/** Keep loading distinct from failure, and bind images to the actual PDF.js
 * document. A foreign appearance must never flash while a revision changes.
 */
export function useNativeAppearancePreviews(doc: PDFDocumentProxy, annotations: PdfAnnotation[]): {
  images: Record<string, string>;
  editedImages?: Record<string, string>;
  state: NativeAppearancePreviewState;
} {
  const requests = annotations
    .filter((item) => typeof item.data.nativeAppearanceRef === 'string'
      && (item.type === 'stamp' || (item.data.nativeAppearanceImported === true
        && ['textbox', 'callout', 'line', 'arrow', 'shape-rect', 'shape-ellipse', 'shape-cloud'].includes(item.type))))
    .map((item) => ({ id:item.id,ref: item.data.nativeAppearanceRef!, page: item.data.nativeCopySource?.pageNumber ?? item.pageNumber,
      assetId:item.data.nativeCopySource?.assetId }));
  const requestKey = JSON.stringify(requests.sort((a, b) => a.page - b.page || a.ref.localeCompare(b.ref)));
  // Only request actual paint changes in imported drawing artwork. The
  // native renderer resolves each target against the PDF source model.
  const editKey = JSON.stringify(annotations.filter(item=>item.data.nativeAppearanceDirty
    && item.data.nativeAppearanceImported && item.data.nativeAppearanceRef && !item.data.nativeCopySource
    && !item.data.nativeBoxShapeGenerated
    && (['shape-rect','shape-ellipse','shape-cloud','line','arrow'].includes(item.type) || (item.type==='stamp'&&item.data.nativeStampAppearanceKind==='imported'))).map(item=>({
      id:item.id,type:item.type,pageNumber:item.pageNumber,rect:item.rect,createdAt:item.createdAt,updatedAt:item.updatedAt,
      data:Object.fromEntries(['nativeAppearanceRef','backgroundColor','borderColor','borderWidth','borderStyle','opacity',
        'points','paths','rotation','text','content','lineStartCap','lineEndCap','textMarkupQuads'].map(k=>[k,item.data[k]])),
    })));
  const [editedResult,setEditedResult]=useState<{doc:PDFDocumentProxy;key:string;images:Record<string,string>}|null>(null);
  useEffect(()=>{
    let active=true;
    const edits=JSON.parse(editKey) as PdfAnnotation[];
    if(edits.length)void Promise.all([...new Set(edits.map(e=>e.pageNumber))].map(page=>
      renderIsolatedNativeAppearances(doc,page,[],edits.filter(e=>e.pageNumber===page))))
      .then(results=>{if(active)setEditedResult({doc,key:editKey,images:Object.fromEntries(results.flatMap(result=>[...result]))});})
      .catch(error=>{if(active){logError('annotation','Could not render edited native appearances',{error:String(error)});setEditedResult({doc,key:editKey,images:{}});}});
    return ()=>{active=false;};
  },[doc,editKey]);
  const editedImages=editedResult?.doc===doc&&editedResult.key===editKey?editedResult.images:{};

  const [result, setResult] = useState<{
    doc: PDFDocumentProxy;
    requestKey: string;
    images: Record<string, string>;
    externalImages:Record<string,string>;
  } | null>(null);

  useEffect(() => {
    let active = true;
    const wanted = JSON.parse(requestKey) as Array<{id:string;ref:string;page:number;assetId?:string}>;
    if (!wanted.length) return () => { active = false; };
    void (async()=>{
      const local=wanted.filter(item=>!item.assetId);
      const external=wanted.filter(item=>item.assetId);
      const next:Record<string,string>={};
      const externalImages:Record<string,string>={};
      for(const number of new Set(local.map(item=>item.page))){
        try{
          const images=await sourcePageAppearances(doc,number,local.filter(item=>item.page===number).map(item=>item.ref));
          for(const item of local.filter(item=>item.page===number)){const image=images.get(item.ref);if(image)next[item.ref]=image;}
        }catch(cause){logError('annotation','Local appearance preview unavailable',{pageNumber:number,error:String(cause)});}
        if(!active)return;
      }
      for(const assetId of new Set(external.map(item=>item.assetId!))){
        if(!active)return;
        let donor:PDFDocumentProxy|undefined;
        try{
          const bytes=await loadNativeClipboardSource(assetId);
          donor=await getDocument({data:Uint8Array.from(bytes)}).promise;
          const items=external.filter(item=>item.assetId===assetId);
          for(const page of new Set(items.map(item=>item.page))){
            const members=items.filter(item=>item.page===page);
            const images=await sourcePageAppearances(donor,page,members.map(item=>item.ref));
            for(const item of members){const image=images.get(item.ref);if(image)externalImages[item.id]=image;}
          }
        }catch(cause){logError('annotation','Native clipboard appearance unavailable',{assetId,error:String(cause)});}
        finally{if(donor)await donor.destroy().catch(()=>undefined);}
      }
      if(active)setResult({doc,requestKey,images:next,externalImages});
    })().catch(()=>{if(active)setResult({doc,requestKey,images:{},externalImages:{}});});
    return () => { active = false; };
  }, [doc, requestKey]);
  // PDF.js object IDs are only unique within their document. Never show
  // another file's appearance while the new document's images are loading.
  if (!requests.length) return { images: {}, state: 'unavailable' };
  if (result?.doc !== doc || result.requestKey !== requestKey) return { images: {}, state: 'loading' };
  const perObject={...editedImages,...result.externalImages};
  return {images:result.images,...(Object.keys(perObject).length?{editedImages:perObject}:{}),
    state:Object.keys(result.images).length||Object.keys(perObject).length?'ready':'unavailable'};
}

export function useNativeAnnotationAppearances(doc: PDFDocumentProxy, annotations: PdfAnnotation[]): Record<string, string> {
  return useNativeAppearancePreviews(doc, annotations).images;
}

/** @deprecated Use the generic native annotation preview hook. */
export const useNativeStampAppearances = useNativeAnnotationAppearances;
