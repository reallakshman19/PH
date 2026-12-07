import type { PdfRasterizerDocumentLike } from '@/core/ocr/pdfPageRasterizer';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { TextLayerItem } from '@/adapters/pdf-renderer/PdfRendererAdapter';
/** Reuse the production OCR rasterizer and engine on the detached source PDF.
 * Convert fixed PDF-space word boxes to the same display basis as native Find. */
export async function recognizeWorkflowFindPage(doc:PDFDocumentProxy,page:PDFPageProxy,documentFingerprint:string,signal?:AbortSignal):Promise<TextLayerItem[]> {
  const [{rasterizePdfPageForOcr},{runOcrJob}]=await Promise.all([import('@/core/ocr/pdfPageRasterizer'),import('@/core/ocr/ocrJobRunner')]);
  const raster=await rasterizePdfPageForOcr({document:doc as unknown as PdfRasterizerDocumentLike,pageIndex:page.pageNumber-1,scale:2,forceOcr:true,signal});
  const result=await runOcrJob({id:'workflow-find:'+page.pageNumber,documentFingerprint,engineId:'tesseract-js',forceOcr:true,pages:[raster],signal});
  const recognized=result.result.pages.find(p=>p.pageNumber===page.pageNumber);
  if(!recognized||!recognized.words?.length)return [];
  const viewport=page.getViewport({scale:1});
  return recognized.words.flatMap(word=>{
    const {x,y,width,height}=word.bbox;
    const a=viewport.convertToViewportPoint(x,y),b=viewport.convertToViewportPoint(x+width,y+height);
    const w=Math.abs(b[0]-a[0]),h=Math.abs(b[1]-a[1]);
    if(!word.text.trim()||w<=0||h<=0)return [];
    return [{id:word.id,text:word.text,x:Math.min(a[0],b[0]),y:Math.min(a[1],b[1]),width:w,height:h,fontSize:h}];
  });
}
