import {describe,it,expect} from 'vitest';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import {readNativePageStructure} from './nativePageStructure';
import {importOcrTable} from '../ocr/ocrTableImport';
import {exportOcrDocumentDocx} from '../ocr/export/exportOcrDocumentDocx';
import {tableRowsForCsv} from '../writer-v2/table-pro/tableCsv';
import type {OcrPageResult,OcrTableBlock} from '../ocr/types';
const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const direct=(parent:Element,name:string)=>Array.from(parent.children).filter(el=>el.namespaceURI===ns&&el.localName===name);
const content=(e:Element)=>Array.from(e.getElementsByTagNameNS(ns,'t')).map(n=>n.textContent??'').join('');
const exportXml=async(p:OcrPageResult)=>new DOMParser().parseFromString(await(await JSZip.loadAsync((await exportOcrDocumentDocx({documentFingerprint:'ir-real-source',engineId:'tesseract-js',profileId:'default',createdAt:'2026-12-10',pages:[p],diagnostics:[]})).bytes)).file('word/document.xml')!.async('string'),'application/xml');
describe('actual native PDF sparse tables and bullet semantics',()=>{
 for(const columns of [3,4])for(const gap of [0,1,2])for(const size of [10,12])it('sparse captioned grid '+columns+'/'+gap+'/'+size,async()=>{
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),sheet=pdf.addPage([620,700]);
  const matrix=[['TAG','PRESSURE','TEMP','UNIT'].slice(0,columns),['A01','12.50','200','kPa'].slice(0,columns),['A02','-40','125','kPa'].slice(0,columns),['A03','10','75','kPa'].slice(0,columns)];
  matrix[2][gap%2+1]='';
  if(gap===2)matrix[3][2]='';
  sheet.drawText('Table 9: Design values',{x:40,y:640,size:12,font});
  for(const [r,row] of matrix.entries())for(const [c,text] of row.entries())if(text)sheet.drawText(text,{x:40+c*130,y:612-r*25,size,font});
  sheet.drawText('END OF SCHEDULE',{x:40,y:390,size:11,font});
  const proxy=await getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise;
  try{
   const p=(await readNativePageStructure(await proxy.getPage(1),proxy,new AbortController().signal))!;
   const tables=p.blocks.filter(b=>b.type==='table') as OcrTableBlock[];
   expect(tables).toHaveLength(1);
   const before=JSON.stringify(p);
   expect(tableRowsForCsv(importOcrTable(tables[0],{viewportTransform:p.viewportTransform}).data)).toEqual(matrix);
   const owners=tables[0].rows.flatMap(r=>r.cells.flatMap(c=>c.sourceRunIds??[]));
   expect(new Set(owners).size).toBe(owners.length);
   expect(owners).toHaveLength(matrix.flat().filter(Boolean).length);
   const xml=await exportXml(p),body=xml.getElementsByTagNameNS(ns,'body')[0];
   expect(direct(body,'tbl').map(t=>direct(t,'tr').map(r=>direct(r,'tc').map(content)))).toEqual([matrix]);
   expect(JSON.stringify(p)).toBe(before);
  }finally{await proxy.destroy();}
 });
 for(const size of [9,10,11,12,14,16])for(const rotation of [0,90])it('explicit list '+size+'/'+rotation,async()=>{
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica),sheet=pdf.addPage([540,680]);
  // Rotation is represented by the physical page, not a changed reading.
  // For a rotated sheet, retain the source bullet tokens even if it cannot
  // safely be classified as a horizontal editable list.
  if(rotation){const {degrees}=await import('pdf-lib');sheet.setRotation(degrees(rotation));}
  for(const [i,label] of ['Inspect valve','Confirm pressure','Record temperature'].entries())sheet.drawText('• '+label,{x:40,y:600-i*size*1.4,size,font});
  sheet.drawText('END CONTROL',{x:40,y:450,size,font});
  const proxy=await getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise;
  try{
   const p=(await readNativePageStructure(await proxy.getPage(1),proxy,new AbortController().signal))!;
   const xml=await exportXml(p),body=xml.getElementsByTagNameNS(ns,'body')[0];
   const text=content(body);
   for(const label of ['Inspect valve','Confirm pressure','Record temperature','END CONTROL'])expect(text.split(label)).toHaveLength(2);
   if(!rotation)expect(xml.getElementsByTagNameNS(ns,'numPr')).toHaveLength(3);
  }finally{await proxy.destroy();}
 });
});
