import type { PDFPageProxy } from 'pdfjs-dist';
import type { PdfRect,OcrTableBlock } from '../ocr/types';
import { readNativePageTextContent } from './nativePageTextContent';
import { readNativePageOperators,nativePageImagePaint } from './nativePageOperators';
import { classifyNativeTextPaint } from './nativeTextVisibility';
import { readNativeSourceScene } from './nativeSourceScene';
import { nativeTableRuns } from './nativeTableRuns';
import { nativeTablesFromScene } from '../ocr/nativeTableFromGeometry';
import { extractScaleOneViewportTransform,projectRectWithAffineTransform } from '../ocr/ocrViewportGeometry';

/** Shared document table query. Same immutable page, measured raw runs,
 * source-scene worker and Table Pro topology across consumers. Non-native
 * sources keep their established OCR/text fallback. No raster allocation. */
export async function readNativeDocumentTables(page:PDFPageProxy,selection:PdfRect,signal:AbortSignal):Promise<OcrTableBlock[]>{
 const transform=extractScaleOneViewportTransform(page.getViewport({scale:1}));
 if(!transform)return [];
 const [text,operators]=await Promise.all([
  readNativePageTextContent(page,'raw',()=>page.getTextContent({disableNormalization:true}),signal,'read table text'),
  readNativePageOperators(page,'no-annotations',signal),
 ]);
 const paint=classifyNativeTextPaint(operators);
 if(nativePageImagePaint(operators.fnArray).hasRasterImage||paint==='unsupported')return [];
 const words=nativeTableRuns(text.items,page.pageNumber-1);
 if(!words.length)return [];
 const scene=await readNativeSourceScene(page,undefined,undefined,signal,{page,policy:'no-annotations',operators});
 const tables=nativeTablesFromScene({scene,transform,words,pageIndex:page.pageNumber-1,selection:projectRectWithAffineTransform(selection,transform)});
 return paint==='clipped'?tables.map(table=>({...table,verificationStatus:'draft' as const})):tables;
}
