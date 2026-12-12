import type {PDFPageProxy} from 'pdfjs-dist';
import {hasNativeMathGroupCandidate,projectNativeMathGroups} from '../../document-source/nativeMathGroups';
import type {SourceMathProjection} from '../../document-source/nativeMathProjection';
import {readNativeSourceScene} from '../../document-source/nativeSourceScene';
import {loadPdfDocumentForOcrRasterizer} from '../pdfPageRasterizer';
import type {OcrDocumentResult} from '../types';
import type {OcrDocxSourceOptions} from './ocrDocxSourceImages';
import {throwIfAborted} from '../../cancellation/operationCancellation';

/** Reopen the matching source only for pages with plausible native math
 * fragments. Reuse the shared native scene worker, not a new vector parser.
 * A missing scene or ambiguous witness leaves the normal editable export. */
export async function collectOcrDocxMathGroups(result:OcrDocumentResult,options:OcrDocxSourceOptions){
 const groups=new Map<number,ReadonlyMap<string,SourceMathProjection>>(),warnings:string[]=[];
 if(options.sourceFingerprintMismatch)return {result,groups,warnings};
 const candidates=result.pages.filter(hasNativeMathGroupCandidate);
 if(!candidates.length)return {result,groups,warnings};
 const replacements=new Map<number,OcrDocumentResult['pages'][number]>();
 const signal=options.signal??new AbortController().signal;
 let document:Awaited<ReturnType<typeof loadPdfDocumentForOcrRasterizer>>|undefined;
 try{
  if(options.pdfBytes)try{document=await loadPdfDocumentForOcrRasterizer(options.pdfBytes);}catch(error){throwIfAborted(signal,'load mathematical source');warnings.push('Source fraction-rule evidence unavailable: '+String(error));}
  for(const page of candidates){
   throwIfAborted(signal,'reconstruct source mathematics');
   const index=page.pageIndex??page.pageNumber-1;
   if(page.pageId&&options.pageGraph&&options.pageGraph.pages.find(p=>p.pageId===page.pageId)?.currentIndex!==index)continue;
   let scene;
   if(document&&index>=0&&index<document.numPages)try{
    const proxy=await document.getPage(index+1);
    if('getOperatorList' in proxy&&typeof proxy.getOperatorList==='function'&&'getViewport' in proxy){
     const pdf=proxy as unknown as PDFPageProxy;
     const viewport=pdf.getViewport({scale:1});
     if(page.viewportTransform?.every((v,i)=>Math.abs(v-viewport.transform[i])<.01))scene=await readNativeSourceScene(pdf,undefined,undefined,signal);
    }
   }catch(error){throwIfAborted(signal,'read mathematical rules');warnings.push('Page '+(index+1)+': source fraction-rule evidence unavailable: '+String(error));}
   const projected=projectNativeMathGroups(page,scene);
   if(projected.projections.size){replacements.set(index,projected.page);groups.set(index,projected.projections);}
  }
 }finally{await document?.destroy?.().catch(()=>undefined);}
 if(groups.size)warnings.push([...groups.values()].reduce((n,g)=>n+g.size,0)+' spatial mathematical group(s) reconstructed from current source evidence. Original OCR remains unchanged.');
 return {result:{...result,pages:result.pages.map(p=>replacements.get(p.pageIndex??p.pageNumber-1)??p)},groups,warnings};
}
