import { describe,expect,it } from 'vitest';
import { PDFDocument, degrees, PDFName, PDFNumber } from 'pdf-lib';
import type { WriterElementV2 } from '../types';
import { allocateRecoveringTableRegion } from './writerTableFlowAllocator';
import { planExistingPdfWriterFlow, exportFlattenedWriterPdf } from './flattenedPdfExport';
import { readPdfFlowPageBasis } from './pdfFlowPageBasis';
import { exportRoundTripWriterPdf } from './roundTripPdfExport';
import { extractWriterProjectFromPdf } from './roundTripPdfImport';

async function fixture(){
 const doc=await PDFDocument.create();
 const a=doc.addPage([300,250]),b=doc.addPage([360,280]);
 a.drawText('ORIGINAL-A',{x:15,y:230,size:10});
 b.drawText('ORIGINAL-B',{x:15,y:260,size:10});
 b.setCropBox(10,20,320,240); b.setRotation(degrees(90));
 b.node.set(PDFName.of('UserUnit'),PDFNumber.of(2));
 const e:WriterElementV2={id:'table',type:'tableBox',documentFingerprint:'d',pageId:'a',pageIndex:0,
  rect:{x:20,y:40,width:220,height:65},style:{zIndex:0,fontSize:10,fontFamily:'Helvetica'},createdAt:'',updatedAt:'',hidden:false,locked:false,
  pdfFlowBasis:await readPdfFlowPageBasis(a),pdfFlowSlots:[{pageId:'b',pageIndex:1,rect:{x:20,y:20,width:140,height:80},basis:await readPdfFlowPageBasis(b)}],
  tableData:{columns:[{id:'a',label:'HDR',width:110},{id:'b',label:'Notes',width:110}],
   rows:Array.from({length:18},(_,i)=>({id:'r'+i,height:28,cells:[{id:'a'+i,text:'LINE'+String(i).padStart(3,'0')},{id:'b'+i,text:'text '+i}]}))}};
 return {doc,e};
}

describe('recovering Writer table continuation',()=>{
 it('skips short regions and fits one oversized group only on a fresh page',()=>{
  const groups=[{start:0,end:2},{start:2,end:3}], heights=[70,50,15];
  expect(allocateRecoveringTableRegion(groups,heights,20,50,0)).toMatchObject({next:0,height:0});
  expect(allocateRecoveringTableRegion(groups,heights,20,100,0,true)).toMatchObject({next:1,start:0,end:2,height:100,scale:100/140});
 });
 it('reflows different widths, appends pages without changing source, and assigns all rows once',async()=>{
  const {doc,e}=await fixture();const before=JSON.stringify(e);
  const plan=(await planExistingPdfWriterFlow(doc,[e]))!;
  expect(plan.continuationPageCount).toBeGreaterThan(0);
  expect(plan.unplacedRows).toBeNull();expect(doc.getPageCount()).toBe(2);
  expect(plan.fragments[0].table?.data.widths.reduce((a,b)=>a+b,0)).toBeCloseTo(220);
  expect(plan.fragments[1].table?.data.widths.reduce((a,b)=>a+b,0)).toBeCloseTo(140);
  expect(plan.fragments.flatMap(f=>f.table?Array.from({length:f.table.end-f.table.start},(_,i)=>f.table!.start+i):[])).toEqual(Array.from({length:18},(_,i)=>i));
  expect(JSON.stringify(e)).toBe(before);
  const original=await doc.save();
  const result=await exportFlattenedWriterPdf({pdfBytes:original,elements:[e]});
  expect(result.pageCount).toBe(2+plan.continuationPageCount!);
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf=await getDocument({data:result.bytes.slice()}).promise;
  try {
   const text:string[]=[];
   for(let i=1;i<=pdf.numPages;i++){
    const page=await pdf.getPage(i);
    text.push((await page.getTextContent()).items.filter(v=>'str'in v).map(v=>v.str).join(' '));
   }
   expect(text[0]).toContain('ORIGINAL-A');expect(text[1]).toContain('ORIGINAL-B');
   expect(text.join(' ').match(/LINE\d{3}/g)).toEqual(Array.from({length:18},(_,i)=>'LINE'+String(i).padStart(3,'0')));
  } finally {await pdf.destroy();}
 });
 it('skips a stale existing region and retains the model in editable PDF roundtrip',async()=>{
  const {doc,e}=await fixture();
  e.pdfFlowSlots![0].basis.rotation=0;
  const plan=(await planExistingPdfWriterFlow(doc,[e]))!;
  expect(plan.warnings?.some(w=>w.includes('geometry changed'))).toBe(true);
  expect(plan.fragments.some(f=>f.pageIndex===1)).toBe(false);
  const original=await doc.save();
  const output=await exportRoundTripWriterPdf({pdfBytes:original,documentFingerprint:'d',elements:[e]});
  const opened=await extractWriterProjectFromPdf(output.bytes);
  expect(opened?.elements[0].tableData).toEqual(e.tableData);
  expect(opened?.originalPdfBytes).toEqual(original);
 });
 it('recovers covered text and inconsistent topology without mutating the saved table',async()=>{
  const {doc,e}=await fixture();
  const rows=e.tableData!.rows;
  rows[0].cells[0].rowSpan=2;
  rows[1].cells[0].mergedInto={rowIndex:0,columnIndex:0};
  const before=JSON.stringify(e);
  const plan=(await planExistingPdfWriterFlow(doc,[e]))!;
  expect(plan.warnings?.some(w=>w.includes('merged cells were recovered'))).toBe(true);
  const first=plan.fragments.find(f=>f.table)?.table?.data.rows[0][0];
  expect(first?.text).toContain('LINE000');
  expect(first?.text).toContain('LINE001');
  expect(JSON.stringify(e)).toBe(before);
 });
});
