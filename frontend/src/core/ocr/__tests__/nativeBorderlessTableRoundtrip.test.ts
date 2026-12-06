import { describe,it,expect } from 'vitest';
import { PDFDocument,StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { convertTextContentToOcrPageResult } from '../ocrPdfSourceBridge';
import { recoverOcrTableForInsertion } from '../ocrTableFallback';
import { importOcrTable } from '../ocrTableImport';
import { guidedRegionTableToWriter } from '../guidedRegionTableToWriter';
import { createOcrRegion } from '../ocrRegionModel';
import { exportRoundTripWriterPdf } from '../../writer-v2/export/roundTripPdfExport';
import { extractWriterProjectFromPdf } from '../../writer-v2/export/roundTripPdfImport';
import { extractScaleOneViewportTransform } from '../ocrViewportGeometry';

const expected=[['Line','Qty','Spec'],['P101','002','A1A'],['P102','003','B2B']];
const rect={x:20,y:60,width:320,height:160};
async function fixture(withNote=false){
 const doc=await PDFDocument.create(),page=doc.addPage([400,300]);
 page.setCropBox(10,20,380,260);
 const font=await doc.embedFont(StandardFonts.Helvetica);
 for(const [r,row] of expected.entries())for(const [c,text] of row.entries()){
  page.drawText(text,{x:[35,155,255][c],y:190-r*30,size:12,font});
 }
 if(withNote)page.drawText('UNASSIGNED-NOTE',{x:35,y:75,size:10,font});
 const bytes=await doc.save();
 const pdf=await getDocument({data:bytes.slice(),useSystemFonts:true}).promise;
 try{
  const source=await pdf.getPage(1),viewport=source.getViewport({scale:1});
  const transform=extractScaleOneViewportTransform(viewport);
  if(!transform)throw new Error('Fixture viewport transform unavailable');
  const text=await source.getTextContent();
  const ocr=convertTextContentToOcrPageResult({pageIndex:0,width:viewport.width,height:viewport.height,
   viewportTransform:transform,items:text.items.flatMap(item=>'str'in item?[item]:[])});
  return {bytes,ocr,transform};
 }finally{await pdf.destroy();}
}

describe('actual borderless native PDF through existing OCR and Writer paths',()=>{
 it('recovers real PDF text in the existing OCR detector and preserves editable values through PDF export',async()=>{
  const {bytes,ocr,transform}=await fixture();
  const region=createOcrRegion({id:'native',documentFingerprint:'doc',pageIndex:0,mode:'table',bbox:rect});
  const result=guidedRegionTableToWriter(region,{kind:'table',table:null,nativeByCell:new Map(),
   sourceImage:new Uint8Array(),width:320,height:160,nativeWords:ocr.words??[],viewportTransform:transform});
  expect(result.element.tableData?.rows.map(row=>row.cells.map(c=>c.text))).toEqual(expected);
  const output=await exportRoundTripWriterPdf({pdfBytes:bytes,elements:[result.element],documentFingerprint:'doc'});
  const reopened=await extractWriterProjectFromPdf(output.bytes);
  expect(reopened?.elements[0].tableData).toEqual(result.element.tableData);
  expect(reopened?.originalPdfBytes).toEqual(bytes);
 });
 it('retains an irregular region with residual text rather than silently dropping a note',async()=>{
  const {ocr,transform}=await fixture(true);
  const result=recoverOcrTableForInsertion({id:'irregular',pageIndex:0,rect,words:ocr.words??[],viewportTransform:transform});
  const data=importOcrTable(result.block).data;
  const all=data.rows.flatMap(row=>row.cells.map(c=>c.text)).join(' ');
  for(const value of expected.flat())expect(all).toContain(value);
  expect(all).toContain('UNASSIGNED-NOTE');
  expect(data.rows).toHaveLength(4);
  expect(data.columns).toHaveLength(3);
  expect(data.rows.slice(0,3).map(row=>row.cells.map(cell=>cell.text))).toEqual(expected);
  expect(data.rows[3].cells[0]).toMatchObject({text:'UNASSIGNED-NOTE',colSpan:3});
 });
});
