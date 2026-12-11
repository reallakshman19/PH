import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {applyOcrCorrectionsToDocument,createOcrCorrection} from './ocrCorrections';
import {createOcrProjectPayload,writeOcrProjectPayloadToZip,readOcrProjectPayloadFromZip} from './ocrProjectCodec';
import {buildOcrSearchIndex} from './ocrSearchIndex';
import {exportOcrDocumentDocx} from './export/exportOcrDocumentDocx';
import type {OcrDocumentResult,OcrTableBlock,OcrWord} from './types';
const words:OcrWord[]=['a','b','c','d'].map((id,i)=>({id,pageIndex:0,text:'12.50',normalizedText:'12.50',confidence:1,bbox:{x:20+(i%2)*100,y:100-Math.floor(i/2)*20,width:40,height:10}}));
const table:OcrTableBlock={id:'table',type:'table',rect:{x:20,y:70,width:140,height:40},wordIds:words.map(w=>w.id),rows:[0,1].map(r=>({id:'r'+r,cells:words.slice(r*2,r*2+2).map(w=>({id:'c'+w.id,wordIds:[w.id],text:w.text,bbox:w.bbox,confidence:1}))}))};
const raw:OcrDocumentResult={documentFingerprint:'source',createdAt:'2026-12-11',engineId:'tesseract-js',profileId:'clean-scan',diagnostics:[],pages:[{pageIndex:0,pageNumber:1,status:'success',words,blocks:[table]}]};
const correction=createOcrCorrection({id:'fix',documentFingerprint:'source',pageIndex:0,targetId:'b',targetType:'word',originalText:'12.50',correctedText:'−12.50',bbox:words[1].bbox});
describe('owned cell word corrections',()=>{
 it('CF: changes only the selected identical value in actual editable DOCX',async()=>{
  const before=JSON.stringify(raw),result=applyOcrCorrectionsToDocument(raw,[correction]);
  const t=result.pages[0].blocks[0] as OcrTableBlock;
  expect(t.rows.map(r=>r.cells.map(c=>c.text))).toEqual([['12.50','−12.50'],['12.50','12.50']]);
  const output=await exportOcrDocumentDocx(result);
  const xml=await(await JSZip.loadAsync(output.bytes)).file('word/document.xml')!.async('string');
  expect(xml).toContain('−12.50');expect(xml).toContain('w:tbl');expect(JSON.stringify(raw)).toBe(before);
 });
 it('CF: shared ambiguous ownership never changes either cell',()=>{
  const t={...table,rows:[{...table.rows[0],cells:table.rows[0].cells.map(c=>({...c,wordIds:['b']}))},table.rows[1]]};
  const result=applyOcrCorrectionsToDocument({...raw,pages:[{...raw.pages[0],blocks:[t]}]},[correction]);
  expect((result.pages[0].blocks[0] as OcrTableBlock).rows[0].cells.map(c=>c.text)).toEqual(['12.50','12.50']);
 });
 it('GF: explicit cell edit wins over a source word correction',()=>{
  const explicit={...correction,id:'cell-fix',targetType:'tableCell' as const,targetId:'cb',correctedText:'15.00'};
  const result=applyOcrCorrectionsToDocument(raw,[correction,explicit]);
  expect((result.pages[0].blocks[0] as OcrTableBlock).rows[0].cells[1].text).toBe('15.00');
 });
});

it('GF: preserves cell identity and corrected reading across two real ZIP round trips and search projection',async()=>{
 const initial=createOcrProjectPayload({documentFingerprint:raw.documentFingerprint,result:raw,corrections:[correction]});
 let payload=initial;
 for(let cycle=0;cycle<2;cycle++){
  const zip=new JSZip();await writeOcrProjectPayloadToZip(zip,payload);
  payload=(await readOcrProjectPayloadFromZip(await JSZip.loadAsync(await zip.generateAsync({type:'uint8array'}))))!;
  const reopened=payload.result!;
  expect((reopened.pages[0].blocks[0] as OcrTableBlock).rows[0].cells[1].wordIds).toEqual(['b']);
  const derived=applyOcrCorrectionsToDocument(reopened,payload.corrections);
  const cells=buildOcrSearchIndex({document:derived,corrections:payload.corrections}).items.filter(item=>item.source==='ocrTableCell');
  expect(cells.find(item=>item.targetId==='cb')?.text).toBe('−12.50');
  expect(cells.find(item=>item.targetId==='ca')?.text).toBe('12.50');
 }
 expect((initial.result!.pages[0].blocks[0] as OcrTableBlock).rows[0].cells[1].wordIds).not.toBe(table.rows[0].cells[1].wordIds);
});
