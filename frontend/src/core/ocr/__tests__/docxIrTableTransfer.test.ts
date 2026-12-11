import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {createOcrTableReviewModel,ocrTableReviewModelToWriterTableData,updateOcrTableReviewCellText} from '../ocrTableReviewModel';
import {applyOcrCorrectionsToDocument,createOcrCorrection} from '../ocrCorrections';
import {convertOcrDocumentToWriterElements} from '../ocrDocumentToWriterV2';
import {tableRowsForCsv} from '../../writer-v2/table-pro/tableCsv';
import {exportWriterDocx} from '../../writer-v2/export/writerDocxExporter';
import type {OcrDocumentResult,OcrTableBlock,OcrTableCell} from '../types';

// Generated engineering-style source data, not the private Owner PDF.
// Exercise real import, review, correction, CSV and DOCX production modules.
const bbox=(x:number,y:number,width=50,height=20)=>({x,y,width,height});
const cell=(id:string,text:string,x:number,y:number,extra:Partial<OcrTableCell>={}):OcrTableCell=>({id,text,confidence:1,bbox:bbox(x,y),...extra});
function table():OcrTableBlock{
 return {id:'table',type:'table',rect:bbox(0,0,100,80),rows:[
  {id:'header',cells:[cell('head','Units',0,60,{bbox:bbox(0,60,100),colSpan:2})]},
  {id:'data',cells:[cell('unit','cm3',0,30,{bbox:bbox(0,30,50,30),runs:[{text:'cm'},{text:'3',script:'super'}]}),cell('value','-12.5',50,30,{bbox:bbox(50,30,50,30)})]},
  {id:'blank',cells:[cell('empty1','',0,10),cell('empty2','',50,10)]},
 ]};
}
function document(source=table(),fingerprint='doc-a'):OcrDocumentResult{
 return {documentFingerprint:fingerprint,createdAt:'2026-01-01T00:00:00Z',engineId:'tesseract-js',profileId:'default',diagnostics:[],pages:[{status:'complete',pageIndex:0,pageNumber:1,blocks:[source]}]};
}
function correction(fingerprint='doc-a'){
 return createOcrCorrection({id:'fix-unit',documentFingerprint:fingerprint,pageIndex:0,targetId:'unit',targetType:'tableCell',originalText:'cm3',correctedText:'mm3',bbox:bbox(0,30,50,30)});
}
const review=(source=table())=>createOcrTableReviewModel(source,{useFirstRowAsHeader:false});
describe('engineering table transfer — DOCX-IR A1+B1',()=>{
 it('C1 retains text and superscript when editing the base unit and reverting',()=>{
  const raw=review();
  // Writer materializes its inherited cell style in the canonical runs.
  // Verify the complete resolved formatting, not just the input's sparse overrides.
  const original=ocrTableReviewModelToWriterTableData(raw).rows[1].cells[0].runs!;
  expect(original).toHaveLength(2);
  expect(original[0]).toMatchObject({text:'cm'});
  expect(original[1]).toMatchObject({text:'3',script:'super'});
  const edited=updateOcrTableReviewCellText(raw,{rowIndex:1,columnIndex:0,text:'mm3'});
  expect(ocrTableReviewModelToWriterTableData(edited).rows[1].cells[0].runs).toEqual([{...original[0],text:'mm'},original[1]]);
  const restored=updateOcrTableReviewCellText(edited,{rowIndex:1,columnIndex:0,text:'cm3'});
  expect(ocrTableReviewModelToWriterTableData(restored).rows[1].cells[0].runs).toEqual(original);
 });
 it('C2 retains merged owner, signed value, empty row and source row height in review and CSV',()=>{
  const data=ocrTableReviewModelToWriterTableData(review());
  expect(data.rows[0].cells[0].colSpan).toBe(2);
  expect(data.rows[0].cells[1].mergedInto).toEqual({rowIndex:0,columnIndex:0});
  expect(data.rows[1].height).toBe(30);
  expect(tableRowsForCsv(data)).toEqual([['Units',''],['cm³','-12.5'],['','']]);
 });
 it('C3 emits editable native Word table with grid span and superscript from reviewed data',async()=>{
  const elements=convertOcrDocumentToWriterElements(document()).elements;
  const data=ocrTableReviewModelToWriterTableData(review());
  const output=await exportWriterDocx({elements:[{...elements[0],tableData:data}]});
  const xml=await (await JSZip.loadAsync(output.bytes)).file('word/document.xml')!.async('string');
  expect(output.fatal).toBe(false);
  expect(xml).toMatch(/<w:tbl[ >]/);
  expect(xml).toContain('w:gridSpan');
  expect(xml).toContain('w:val="superscript"');
  expect(xml).toContain('-12.5');
  expect(xml.match(/<w:tr[ >]/g)).toHaveLength(3);
 });
 it('G1 correction preserves raw source and propagates rich runs into document conversion',()=>{
  const raw=document();
  const before=JSON.stringify(raw);
  const derived=applyOcrCorrectionsToDocument(raw,[correction()]);
  const data=convertOcrDocumentToWriterElements(derived).elements[0].tableData!;
  expect(data.rows[1].cells[0].runs).toEqual([{text:'mm'},{text:'3',script:'super'}]);
  expect(tableRowsForCsv(data)[1]).toEqual(['mm³','-12.5']);
  expect(JSON.stringify(raw)).toBe(before);
 });
 it('G2 correction is isolated across documents and repeated source conversion',()=>{
  const other=document(table(),'doc-b');
  const after=applyOcrCorrectionsToDocument(other,[correction()]);
  const data=convertOcrDocumentToWriterElements(after).elements[0].tableData!;
  expect(tableRowsForCsv(data)[1]).toEqual(['cm³','-12.5']);
  const raw=document();
  const one=convertOcrDocumentToWriterElements(applyOcrCorrectionsToDocument(raw,[correction()])).elements[0].tableData;
  const two=convertOcrDocumentToWriterElements(applyOcrCorrectionsToDocument(raw,[correction()])).elements[0].tableData;
  expect(two).toEqual(one);
 });
});

describe('review-to-Writer measured appearance custody',()=>{
 const styled=()=>{
  const t=table();
  t.id='native-borderless-review';
  t.source='native-pdf';
  t.rows[1].cells[0].sourceStyle={fontFamily:'Times New Roman',fontSize:12,bold:false,alignment:'right',verticalAlign:'middle',backgroundColor:'#E0E1E2',sourceAlignment:'left',sourceInsets:{left:4,right:0},borders:{bottom:{style:'single',color:'#234567',width:0.75}}};
  return t;
 };
 it('CF1 preserves measured appearance and alignment rather than replacing it with review confidence color',()=>{
  const src=styled(),model=review(src),data=ocrTableReviewModelToWriterTableData(model);
  expect(data.rows[1].cells[0].style).toMatchObject(src.rows[1].cells[0].sourceStyle!);
 });
 it('CF2 preserves inherited borderless topology styling',()=>{
  const data=ocrTableReviewModelToWriterTableData(review(styled()));
  expect(data.defaultCellStyle?.borders?.top?.style).toBe('none');
  expect(data.defaultCellStyle?.borders?.bottom?.style).toBe('none');
  expect(data.rows[0].cells[0].colSpan).toBe(2);
  expect(data.rows[0].cells[1].mergedInto).toEqual({rowIndex:0,columnIndex:0});
 });
 it('CF3 preserves rich units, signed readings, genuine blanks and appearance through edits',()=>{
  const src=styled(),model=review(src),edited=updateOcrTableReviewCellText(model,{rowIndex:1,columnIndex:0,text:'mm3'});
  const data=ocrTableReviewModelToWriterTableData(edited);
  expect(data.rows[1].cells[0].style).toMatchObject(src.rows[1].cells[0].sourceStyle!);
  expect(tableRowsForCsv(data)).toEqual([['Units',''],['mm³','-12.5'],['','']]);
 });
 it('CF4 does not alias nested source style or review style when transferring',()=>{
  const src=styled(),before=JSON.stringify(src),model=review(src),modelBefore=JSON.stringify(model);
  const data=ocrTableReviewModelToWriterTableData(model),style=data.rows[1].cells[0].style!;
  style.sourceInsets!.left=99;style.borders!.bottom!.width=5;
  expect(JSON.stringify(src)).toBe(before);expect(JSON.stringify(model)).toBe(modelBefore);
 });
 it('CF5 emits measured color in editable Word after actual reviewed table transfer',async()=>{
  const src=styled(),elements=convertOcrDocumentToWriterElements(document(src)).elements;
  const data=ocrTableReviewModelToWriterTableData(review(src));
  const out=await exportWriterDocx({elements:[{...elements[0],tableData:data}]});
  const xml=await (await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
  expect(out.fatal).toBe(false);
  expect(xml).toContain('E0E1E2');expect(xml).toContain('234567');
  expect(xml).toContain('-12.5');expect(xml).toContain('w:gridSpan');
 });
 it('GF1 low-confidence blank cells remain blank, not manufactured readings',()=>{
  const src=styled();src.rows[2].cells[0].confidence=0.1;
  const data=ocrTableReviewModelToWriterTableData(review(src));
  expect(data.rows[2].cells[0].text).toBe('');
  expect(data.rows[2].cells[0].style?.backgroundColor).toBeUndefined();
 });
 it('GF2 repeated transfer retains exact source ownership, values and dimensions',()=>{
  const src=styled(),before=JSON.stringify(src),model=review(src);
  expect(ocrTableReviewModelToWriterTableData(model)).toEqual(ocrTableReviewModelToWriterTableData(model));
  expect(JSON.stringify(src)).toBe(before);
  expect(ocrTableReviewModelToWriterTableData(model).rows[1].height).toBe(30);
 });
});
