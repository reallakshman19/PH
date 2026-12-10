import {describe,it,expect} from 'vitest';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import {rasterizePdfPageForOcr,type PdfRasterizerDocumentLike} from '../ocr/pdfPageRasterizer';
import {clearNativeEvidenceCache,getNativeEvidenceBudget,getNativeEvidenceDiagnostics} from './nativeEvidenceCache';
import {exportOcrDocumentDocx} from '../ocr/export/exportOcrDocumentDocx';
import type {OcrPageResult} from '../ocr/types';
describe('native PDF bytes to editable DOCX end-to-end scale',()=>{
 for(const count of [10,158,500])it('three cold/warm passes over '+count+' actual native PDF pages',async()=>{
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
  const markers=Array.from({length:count},(_,i)=>'NATIVE-SCALE-'+String(i+1).padStart(4,'0'));
  for(const marker of markers)pdf.addPage([500,600]).drawText(marker,{font,x:40,y:500,size:12});
  const bytes=await pdf.save();
  for(let repeat=0;repeat<3;repeat++){
   clearNativeEvidenceCache();
   const document=await getDocument({data:bytes.slice(),useSystemFonts:true}).promise;
   try{
    for(const phase of ['cold','warm']){
     const begin=performance.now(),pages:OcrPageResult[]=[];
     for(let i=0;i<count;i++){
      const raster=await rasterizePdfPageForOcr({document:document as unknown as PdfRasterizerDocumentLike,pageIndex:i,skipNativePageRaster:true,signal:new AbortController().signal});
      expect(raster.imageBytes).toHaveLength(0);
      expect(raster.nativePageResult?.blocks.map(b=>b.text).join(' ')).toContain(markers[i]);
      pages.push(raster.nativePageResult!);
     }
     const recognitionMs=Math.round(performance.now()-begin),out=await exportOcrDocumentDocx({documentFingerprint:'native-scale-'+count,engineId:'tesseract-js',profileId:'default',createdAt:'2026-12-10',diagnostics:[],pages});
     const xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
     expect(out.fatal).toBe(false);expect(out.sourcePageCount).toBe(count);
     expect(xml.match(/NATIVE-SCALE-\d{4}/g)).toEqual(markers);
     const cache=getNativeEvidenceDiagnostics(),budget=getNativeEvidenceBudget();
     expect(cache.entries).toBeLessThanOrEqual(budget.maxEntries);expect(cache.estimatedBytes).toBeLessThanOrEqual(budget.maxEstimatedBytes);
     process.stdout.write('DOCX_NATIVE_SCALE '+JSON.stringify({count,repeat,phase,recognitionMs,totalMs:Math.round(performance.now()-begin),sourceBytes:bytes.length,docxBytes:out.bytes.length,cache,processRss:process.memoryUsage().rss})+'\n');
    }
   }finally{await document.destroy();clearNativeEvidenceCache();}
  }
 },180000);
});
