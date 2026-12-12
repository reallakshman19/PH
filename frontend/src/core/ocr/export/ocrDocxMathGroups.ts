import type {PDFPageProxy} from 'pdfjs-dist';
import {pdfLib} from '../../pdf/lazyPdfLib';
type PdfLibDocument = Awaited<ReturnType<Awaited<ReturnType<typeof pdfLib>>['PDFDocument']['load']>>;
import {readExistingTextPageContentStreamsFromDocument} from '../../../adapters/pdf-text/PdfLibExistingTextContentStreams';
import {readExistingTextScopedProgram} from '../../existing-text/existingTextPageProgram';
import {hasCompoundVectorCandidate,projectCompoundVectorMarks} from '../../document-source/nativeCompoundVectorProjection';
import {hasNativeMathGroupCandidate,projectNativeMathGroups} from '../../document-source/nativeMathGroups';
import type {SourceMathProjection} from '../../document-source/nativeMathProjection';
import {readNativeSourceScene} from '../../document-source/nativeSourceScene';
import {loadPdfDocumentForOcrRasterizer} from '../pdfPageRasterizer';
import type {OcrDocumentResult} from '../types';
import type {OcrDocxSourceOptions} from './ocrDocxSourceImages';
import {throwIfAborted,raceWithAbort} from '../../cancellation/operationCancellation';

/** Reopen the matching source only for pages with plausible native math
 * fragments. Reuse the shared native scene worker, not a new vector parser.
 * A missing scene or ambiguous witness leaves the normal editable export. */
export async function collectOcrDocxMathGroups(result:OcrDocumentResult,options:OcrDocxSourceOptions){
 const groups=new Map<number,ReadonlyMap<string,SourceMathProjection>>(),warnings:string[]=[];
 if(options.sourceFingerprintMismatch)return {result,groups,warnings};
 const candidates=result.pages.filter(p=>hasNativeMathGroupCandidate(p)||hasCompoundVectorCandidate(p));
 if(!candidates.length)return {result,groups,warnings};
 const replacements=new Map<number,OcrDocumentResult['pages'][number]>();
 const signal=options.signal??new AbortController().signal;
 let document:Awaited<ReturnType<typeof loadPdfDocumentForOcrRasterizer>>|undefined;
 let glyphDocument:PdfLibDocument|undefined;
 let repairedMarks=0;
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
   let current=page,repairs=0;
   if(options.pdfBytes&&document&&index>=0&&index<document.numPages&&hasCompoundVectorCandidate(page))try{
    const proxy=await document.getPage(index+1);
    const viewport=(proxy as unknown as PDFPageProxy).getViewport({scale:1});
    if(page.viewportTransform?.every((v,i)=>Math.abs(v-viewport.transform[i])<.01)){
     const lib=await pdfLib();
     glyphDocument??=await raceWithAbort(lib.PDFDocument.load(options.pdfBytes,{throwOnInvalidObject:false,updateMetadata:false}),signal,'read existing compound-mark glyphs');
     const content=readExistingTextPageContentStreamsFromDocument(glyphDocument,index,lib,signal);
     const program=readExistingTextScopedProgram(content,undefined,true);
     if(program){const correction=projectCompoundVectorMarks(page,program.shows.flatMap(s=>s.glyphs??[]));current=correction.page;repairs=correction.repairs;repairedMarks+=repairs;}
    }
   }catch(error){throwIfAborted(signal,'read compound-mark glyphs');warnings.push('Page '+(index+1)+': compound vector evidence unavailable: '+String(error));}
   const projected=projectNativeMathGroups(current,scene);
   if(projected.projections.size||repairs)replacements.set(index,projected.page);
   if(projected.projections.size)groups.set(index,projected.projections);
  }
 }finally{await document?.destroy?.().catch(()=>undefined);}
 if(repairedMarks)warnings.push(repairedMarks+' existing compound vector mark(s) re-associated using measured source glyph origins. Original OCR remains unchanged.');
 if(groups.size)warnings.push([...groups.values()].reduce((n,g)=>n+g.size,0)+' spatial mathematical group(s) reconstructed from current source evidence. Original OCR remains unchanged.');
 return {result:{...result,pages:result.pages.map(p=>replacements.get(p.pageIndex??p.pageNumber-1)??p)},groups,warnings};
}
