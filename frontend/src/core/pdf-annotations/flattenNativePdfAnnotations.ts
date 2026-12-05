import { createMarkupSpace } from './markupGeometry';
import { parseRootAnnotation } from './nativeAnnotationReader';
import { attachNativeFreeTextAppearance } from './nativeFreeTextAppearance';
import { attachNativeMarkupAppearance } from './nativeMarkupAppearance';
import { readAppearanceOpacity, readFillColor, readStrokeColor, readStrokeWidth } from '@/core/annotations/readers';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { buildNativePolylineAppearance } from './nativePolylineAppearance';
import { buildNativePathFallbackAppearance } from './nativePathFallbackAppearance';
import { buildNativeHighlightAppearance } from './nativeHighlightAppearance';
import { buildNativeSquareAppearance } from './nativeSquareAppearance';

type PdfLib = Awaited<ReturnType<typeof pdfLib>>;
type PDFDict = import('pdf-lib').PDFDict;
type PDFDocument = import('pdf-lib').PDFDocument;
type PDFRef = import('pdf-lib').PDFRef;
type PDFStream = import('pdf-lib').PDFStream;

function numbers(dict: PDFDict, key: string, lib: PdfLib, length: number): number[] | null {
  const array = dict.lookupMaybe(lib.PDFName.of(key), lib.PDFArray);
  if (!array || array.size() !== length) return null;
  const result: number[] = [];
  for (let i = 0; i < length; i++) {
    const value = array.lookupMaybe(i, lib.PDFNumber)?.asNumber();
    if (value === undefined || !Number.isFinite(value)) return null;
    result.push(value);
  }
  return result;
}

const NO_VISIBLE_MARK = Symbol('no visible mark');

function normalAppearance(
  doc: PDFDocument,
  annotation: PDFDict,
  lib: PdfLib,
  subtype: string | undefined,
  pageNumber: number,
): { stream: PDFStream; ref: PDFRef; placementRect?: number[] } | typeof NO_VISIBLE_MARK | null {
  const ap = annotation.lookupMaybe(lib.PDFName.of('AP'), lib.PDFDict);
  const normalRaw = ap?.get(lib.PDFName.of('N'));
  if (!normalRaw) {
    if (!subtype || !['PolyLine','Line','Square','Circle','Highlight','Polygon','Ink'].includes(subtype) || annotation.get(lib.PDFName.of('IRT'))) return null;
    try {
      const rect = numbers(annotation, 'Rect', lib, 4);
      if (!rect) throw new Error('invalid /Rect');
      const generated = subtype === 'Square' || subtype === 'Circle'
        ? buildNativeSquareAppearance(doc, annotation, rect, lib, subtype)
        : subtype === 'Highlight' ? buildNativeHighlightAppearance(doc, annotation, rect, lib)
        : subtype === 'Polygon' || subtype === 'Ink' ? buildNativePathFallbackAppearance(doc, annotation, rect, lib, subtype)
        : buildNativePolylineAppearance(doc, annotation, rect, lib, subtype === 'Line' ? 'Line' : 'PolyLine');
      if (!generated) return NO_VISIBLE_MARK;
      const { bounds, stream } = generated;
      // The synthesized form already uses PDF page coordinates. Keep the
      // annotation's rectangle for the NoRotate pivot and place the form at
      // its full bounds to contain the stroke and endpoint marks.
      return { stream, ref: doc.context.register(stream), placementRect: bounds };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Cannot flatten native ${subtype} annotation on page ${pageNumber}: ${detail}`, { cause: error });
    }
  }
  let raw = normalRaw;
  let target = doc.context.lookup(raw);

  // PDF /AP/N can be a normal Form XObject *or* a dictionary of appearance
  // states. A form must be chosen using the annotation's /AS where present.
  if (target instanceof lib.PDFDict) {
    const appearanceState = annotation.lookupMaybe(lib.PDFName.of('AS'), lib.PDFName);
    // Never guess an appearance for an annotation with multiple normal
    // states. A plausible but wrong state is silent artwork corruption.
    const alternatives = target.keys().filter((name) => name.decodeText() !== 'Off');
    const selected = appearanceState
      ? target.get(appearanceState)
      : alternatives.length === 1 ? target.get(alternatives[0]) : undefined;
    if (!selected) {
      throw new Error('Cannot flatten ambiguous native normal appearance state without a valid /AS.');
    }
    raw = selected;
    target = doc.context.lookup(raw);
  }
  if (!(target instanceof lib.PDFStream)) return null;
  const ref = raw instanceof lib.PDFRef ? raw : doc.context.register(target);
  return { stream: target, ref };
}

/** Calculate the page CTM that maps the normal appearance's transformed
 * /BBox onto the annotation /Rect. The Form XObject applies /Matrix itself.
 */
function placement(
  bbox: number[],
  formMatrix: number[],
  rect: number[],
): [number, number, number, number, number, number] | null {
  const [a, b, c, d, e, f] = formMatrix;
  const corners = [
    [bbox[0], bbox[1]], [bbox[2], bbox[1]],
    [bbox[2], bbox[3]], [bbox[0], bbox[3]],
  ].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const left = Math.min(...corners.map((point) => point[0]));
  const right = Math.max(...corners.map((point) => point[0]));
  const bottom = Math.min(...corners.map((point) => point[1]));
  const top = Math.max(...corners.map((point) => point[1]));
  const w = right - left;
  const h = top - bottom;
  const rw = Math.abs(rect[2] - rect[0]);
  const rh = Math.abs(rect[3] - rect[1]);
  if (w < 1e-7 || h < 1e-7 || rw < 1e-7 || rh < 1e-7) return null;
  const scaleX = rw / w;
  const scaleY = rh / h;
  return [
    scaleX, 0, 0, scaleY,
    Math.min(rect[0], rect[2]) - left * scaleX,
    Math.min(rect[1], rect[3]) - bottom * scaleY,
  ];
}

/** /NoRotate (flag 0x10) keeps an annotation upright when its page has
 * /Rotate. Per ISO 32000 the appearance pivots about the upper-left of /Rect.
 * The page viewer rotates clockwise; page content therefore needs an equal
 * counterclockwise compensation in unrotated page-user coordinates.
 */
export function noRotateCompensation(
  rect: readonly number[],
  pageDegrees: number,
): [number, number, number, number, number, number] | null {
  const degrees = ((pageDegrees % 360) + 360) % 360;
  if (degrees === 0) return null;
  if (rect.length !== 4 || !rect.every(Number.isFinite)
    || ![90, 180, 270].includes(degrees)) {
    throw new Error('Cannot flatten NoRotate annotation with unsupported page geometry or rotation.');
  }
  const left = Math.min(rect[0], rect[2]);
  const top = Math.max(rect[1], rect[3]);
  switch (degrees) {
    case 90: return [0, 1, -1, 0, left + top, top - left];
    case 180: return [-1, 0, 0, -1, 2 * left, 2 * top];
    case 270: return [0, -1, 1, 0, left - top, top + left];
  }
  return null;
}

function isVisible(annotation: PDFDict, lib: PdfLib): boolean {
  const flags = annotation.lookupMaybe(lib.PDFName.of('F'), lib.PDFNumber)?.asNumber() ?? 0;
  // Invisible, Hidden and NoView suppress appearance in display intent.
  return (Math.trunc(flags) & (1 | 2 | 32)) === 0;
}

/**
 * Vector-preserving native flattened export.
 *
 * Every native normal /AP is drawn as a Form XObject into its parent page's
 * content stream. Afterwards, review /Annots are removed (hyperlink /Link\n * navigation remains). This
 * retains CAD page vectors and original stamp, FreeText and line artwork, and
 * does not depend on html/svg re-drawing of rich text. Viewer-drawn PolyLines
 * and plain Squares with no normal /AP use their native geometry and style.
 *
 * If a visible annotation has an unsupported appearance, fail rather than
 * silently dropping it from a purportedly complete flattened export.
 */
export async function flattenNativePdfAnnotations(
  bytes: Uint8Array,
  pageIndices?: readonly number[],
  options?: { preserveFileAttachments?: boolean },
): Promise<Uint8Array> {
  return (await flattenNativePdfAnnotationsWithPageCount(bytes, pageIndices, options)).bytes;
}

export interface RetainedNativeAnnotation {
  pageNumber: number;
  annotationId: string;
  subtype: string;
  reason: string;
}

/** Returns the page count of the same PDF document being serialized. */
export async function flattenNativePdfAnnotationsWithPageCount(
  bytes: Uint8Array,
  pageIndices?: readonly number[],
  options?: { preserveFileAttachments?: boolean; preserveUnsupportedAnnotations?: boolean },
): Promise<{ bytes: Uint8Array; pageCount: number; retainedAnnotations?: RetainedNativeAnnotation[] }> {
  const lib = await pdfLib();
  const pdf = await lib.PDFDocument.load(bytes);
  const retainedAnnotations: RetainedNativeAnnotation[] = [];

  for (const [index, page] of pdf.getPages().entries()) {
    if (pageIndices && !pageIndices.includes(index)) {
      continue;
    }
    const annots = page.node.lookupMaybe(lib.PDFName.of('Annots'), lib.PDFArray);
    if (!annots) continue;
    // Preserve hyperlinks as portable /Link objects. They are navigation,
    // not review markup: flattening appearance-bearing annotations must not
    // silently destroy engineering cross-references. A candidate archival copy
    // also keeps file-attachment annotations so their payload remains accessible.
    const retained = new Set<number>();
    const retainedFamilySeeds = new Set<number>();
    const drawings = new Map<number, () => void>();
    for (let i = 0; i < annots.size(); i++) {
      const original = annots.lookupMaybe(i, lib.PDFDict);
      if (!original) continue;
      // Appearance synthesis may add temporary /AP or /CA entries. Do not
      // change the source root if this annotation later needs preservation.
      const annotation = original.clone();
      const subtype = annotation.lookupMaybe(lib.PDFName.of('Subtype'), lib.PDFName)?.decodeText();
      if (subtype === 'Link' || (options?.preserveFileAttachments && subtype === 'FileAttachment')) {
        retained.add(i);
        continue;
      }
      if (subtype === 'Redact') {
        // Drawing a /Redact annotation's black /AP does not remove the
        // underlying text/images. Never misrepresent appearance flattening
        // as secure content redaction.
        throw new Error('Cannot safely flatten a native /Redact annotation: secure content removal is required.');
      }
      if (subtype === 'Popup') continue;
      try {
      if (!isVisible(annotation, lib)) continue;
      // Viewer-rendered native text and directional markup may legitimately
      // lack /AP. Reuse the existing reader and appearance generators.
      const existingNormal = annotation.lookupMaybe(lib.PDFName.of('AP'),lib.PDFDict)?.get(lib.PDFName.of('N'));
      if (!existingNormal && !annotation.get(lib.PDFName.of('IRT')) && ['FreeText','Underline','StrikeOut','Squiggly'].includes(subtype ?? '')) {
        if (annotation.has(lib.PDFName.of('OC'))) {
          throw new Error(`Cannot synthesize native ${subtype} annotation on page ${index+1}: optional content /OC`);
        }
        const model = parseRootAnnotation(annotation,page,index+1,i,lib);
        const rect = numbers(annotation,'Rect',lib,4) as [number,number,number,number] | null;
        if (!model || !rect) throw Error(`Cannot flatten native ${subtype} annotation on page ${index+1}: invalid geometry`);
        const color = (value:string) => /^#[0-9a-f]{6}$/i.test(value)
          ? {r:parseInt(value.slice(1,3),16)/255,g:parseInt(value.slice(3,5),16)/255,b:parseInt(value.slice(5,7),16)/255}
          : {r:0,g:0,b:0};
        const fill = readFillColor(model);
        // The existing flatten placement applies the root /CA. Generate the
        // missing form at full alpha so opacity is not multiplied twice.
        const alpha = readAppearanceOpacity(model);
        if (alpha === 0) continue;
        if (!annotation.has(lib.PDFName.of('CA'))) annotation.set(lib.PDFName.of('CA'),lib.PDFNumber.of(alpha));
        if (subtype === 'FreeText') {
          const orientation=annotation.lookupMaybe(lib.PDFName.of('Rotate'),lib.PDFNumber)?.asNumber()??0;
          if (orientation%360) throw Error('Unsupported native FreeText rotation');
          await attachNativeFreeTextAppearance(pdf,annotation,model,rect,color(readStrokeColor(model)),
            fill==='transparent'?undefined:color(fill),1,readStrokeWidth(model),lib,undefined,createMarkupSpace(page.getCropBox(),page.getRotation().angle));
        } else {
          const quads=annotation.lookupMaybe(lib.PDFName.of('QuadPoints'),lib.PDFArray);
          if (!quads || quads.size()%8 || !quads.size()) throw Error('Invalid native markup quadrilateral');
          const values=quads.asArray().map(value=>pdf.context.lookup(value,lib.PDFNumber).asNumber());
          for(let q=0;q<values.length;q+=8){
            const pts=[0,1,3,2].map(j=>({x:values[q+j*2],y:values[q+j*2+1]}));
            const cross=pts.map((a,j)=>{const b=pts[(j+1)%4],c=pts[(j+2)%4];return (b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x);});
            if(!cross.every(v=>v>1e-9)&&!cross.every(v=>v< -1e-9))throw Error('Unsupported native markup point order');
          }
          attachNativeMarkupAppearance(pdf,annotation,model,rect,values,color(readStrokeColor(model)),1,readStrokeWidth(model),lib);
        }
      }
      const appearance = normalAppearance(pdf, annotation, lib, subtype, index + 1);
      if (appearance === NO_VISIBLE_MARK) continue;
      if (!appearance) {
        // A Text note with no /AP is a viewer-drawn sticky-note icon, not
        // lost native artwork. Represent it explicitly in the flat copy.
        if (subtype === 'Text' && !annotation.get(lib.PDFName.of('IRT'))) {
          const rect = numbers(annotation, 'Rect', lib, 4);
          if (!rect) throw new Error(`Cannot flatten native note on page ${index + 1}: invalid /Rect`);
          const x = Math.min(rect[0], rect[2]);
          const y = Math.min(rect[1], rect[3]);
          const w = Math.min(Math.abs(rect[2] - rect[0]), 22);
          const h = Math.min(Math.abs(rect[3] - rect[1]), 22);
          if (w && h) drawings.set(i,()=>page.drawRectangle({
            x, y, width: w, height: h,
            color: lib.rgb(1, 0.89, 0.32),
            borderColor: lib.rgb(0.48, 0.38, 0.12),
            borderWidth: 1,
          }));
          continue;
        }
        if (annotation.get(lib.PDFName.of('IRT'))) continue;
        throw new Error(`Cannot flatten native ${subtype ?? 'unknown'} annotation on page ${index + 1}: missing normal /AP`);
      }
      const rect = numbers(annotation, 'Rect', lib, 4);
      const bbox = numbers(appearance.stream.dict, 'BBox', lib, 4);
      const matrix = numbers(appearance.stream.dict, 'Matrix', lib, 6)
        ?? [1, 0, 0, 1, 0, 0];
      const transform = rect && bbox ? placement(bbox, matrix, appearance.placementRect ?? rect) : null;
      if (!transform) {
        throw new Error(`Cannot flatten native ${subtype ?? 'unknown'} annotation on page ${index + 1}: invalid appearance geometry`);
      }

      // Complete all fallible appearance checks before queuing page paint.
      // A failed placement must be classified together with its review family.
      const compensation = (annotation.lookupMaybe(lib.PDFName.of('F'), lib.PDFNumber)?.asNumber() ?? 0) & 16
        ? noRotateCompensation(rect!, page.getRotation().angle) : null;
      const alpha = annotation.lookupMaybe(lib.PDFName.of('CA'), lib.PDFNumber)?.asNumber();
      // Preserve the exact original appearance stream and its font/image
      // resources; only its placement CTM is appended to the parent page.
      drawings.set(i,()=>{
      const xObjectName = page.node.newXObject('PdfHubFlatAnnot', appearance.ref);
      const alphaName = alpha !== undefined && Number.isFinite(alpha)
        && alpha >= 0 && alpha < 1
          ? page.node.newExtGState('PdfHubFlatAnnotAlpha', pdf.context.obj({
              Type: 'ExtGState', ca: alpha, CA: alpha,
            }))
          : null;
      page.pushOperators(
        lib.pushGraphicsState(),
        ...(alphaName ? [lib.setGraphicsState(alphaName)] : []),
        ...(compensation ? [lib.concatTransformationMatrix(...compensation)] : []),
        lib.concatTransformationMatrix(...transform),
        lib.drawObject(xObjectName),
        lib.popGraphicsState(),
      );
      });
      } catch (error) {
        if (!options?.preserveUnsupportedAnnotations) throw error;
        retainedFamilySeeds.add(i);
        const raw=annots.get(i);
        const rawName=original.get(lib.PDFName.of('NM'));
        const resolvedName=rawName?pdf.context.lookup(rawName):undefined;
        const name=resolvedName instanceof lib.PDFString||resolvedName instanceof lib.PDFHexString
          ? resolvedName.decodeText():undefined;
        retainedAnnotations.push({pageNumber:index+1,annotationId:name??raw?.toString()??String(i),
          subtype:subtype??'unknown',reason:error instanceof Error?error.message:String(error)});
      }
    }
    // Resolve family relationships before any page paint. A failed root can
    // have a reply or popup earlier in /Annots; keeping it while also baking
    // that reply would duplicate the annotation and break the review graph.
    if (retainedFamilySeeds.size) {
      const byDict=new Map<PDFDict,number>();
      for(let i=0;i<annots.size();i++){const dict=annots.lookupMaybe(i,lib.PDFDict);if(dict)byDict.set(dict,i);}
      const graph=new Map<number,number[]>();
      const connect=(a:number,b:number)=>{
        const aa=graph.get(a)??[],bb=graph.get(b)??[];aa.push(b);bb.push(a);graph.set(a,aa);graph.set(b,bb);
      };
      for(const [dict,i] of byDict){
        const subtype=dict.lookupMaybe(lib.PDFName.of('Subtype'),lib.PDFName)?.decodeText();
        for(const key of ['IRT','Popup',...(subtype==='Popup'?['Parent']:[])]){
          const raw=dict.get(lib.PDFName.of(key));
          const related=raw?pdf.context.lookup(raw):undefined;
          const other=related instanceof lib.PDFDict?byDict.get(related):undefined;
          if(other!==undefined)connect(i,other);
        }
      }
      const queue=[...retainedFamilySeeds],visited=new Set(queue);
      for(let i=0;i<queue.length;i++){
        retained.add(queue[i]);
        for(const j of graph.get(queue[i])??[])if(!visited.has(j)){visited.add(j);queue.push(j);}
      }
    }
    for(const [i,draw] of drawings)if(!retained.has(i))draw();
    const remaining=annots.asArray().filter((_,i)=>retained.has(i));
    if(remaining.length)page.node.set(lib.PDFName.of('Annots'),pdf.context.obj(remaining));
    else page.node.delete(lib.PDFName.of('Annots'));
  }
  return { bytes: new Uint8Array(await pdf.save()), pageCount: pdf.getPageCount(),
    ...(retainedAnnotations.length?{retainedAnnotations}:{}) };
}
