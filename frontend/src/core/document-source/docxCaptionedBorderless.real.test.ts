import {describe,it,expect} from 'vitest';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {readNativePageStructure} from './nativePageStructure';
import {exportOcrDocumentDocx} from '../ocr/export/exportOcrDocumentDocx';
import {importOcrTable} from '../ocr/ocrTableImport';
import {tableRowsForCsv} from '../writer-v2/table-pro/tableCsv';
import type {OcrTableBlock} from '../ocr/types';
import JSZip from 'jszip';
describe('captioned borderless source recovery',()=>{
 for(const [name,caption,matrix,expected] of [
  ['numeric matrix','Table 7: Test values',[['TAG','VALUE'],['N01','001.50'],['N02','-12.5']],true],
  ['no caption','Load data',[['TAG','VALUE'],['N01','001.50'],['N02','-12.5']],false],
  ['non numeric prose','Table 7: Test values',[['First','Second'],['ordinary prose','continued prose'],['another line','still prose']],false],
 ] as const)it(name,async()=>{
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),sheet=pdf.addPage([500,600]);
  sheet.drawText(caption,{x:40,y:550,size:12,font});
  for(const [r,row] of matrix.entries())for(const [c,text] of row.entries())sheet.drawText(text,{x:40+c*150,y:527-r*22,size:11,font});
  sheet.drawText('Separate source paragraph.',{x:40,y:390,size:11,font});
  const proxy=await getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise;
  try{
   const source=(await readNativePageStructure(await proxy.getPage(1),proxy,new AbortController().signal))!;
   const tables=source.blocks.filter(b=>b.type==='table') as OcrTableBlock[];
   expect(tables).toHaveLength(expected?1:0);
   if(expected){expect(tableRowsForCsv(importOcrTable(tables[0],{viewportTransform:source.viewportTransform}).data)).toEqual(matrix);expect(tables[0].verificationStatus).toBe('draft');}
   const out=await exportOcrDocumentDocx({documentFingerprint:'borderless-source',createdAt:'2026-12-10',engineId:'tesseract-js',profileId:'default',diagnostics:[],pages:[source]});
   const xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
   for(const token of [caption,...matrix.flat(),'Separate source paragraph.'])expect(xml.split(token)).toHaveLength(2);
  }finally{await proxy.destroy();}
 });
});
