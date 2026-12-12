import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {exportOcrDocumentDocx} from '../export/exportOcrDocumentDocx';
import type {OcrDocumentResult} from '../types';
const doc=(count:number,tag:string):OcrDocumentResult=>({documentFingerprint:tag,createdAt:'2026-12-10',engineId:'tesseract-js',profileId:'default',diagnostics:[],
 pages:Array.from({length:count},(_,i)=>({pageIndex:i,pageNumber:i+1,status:'success',blocks:[{id:'p'+i,type:'paragraph',text:tag+'-'+String(i+1).padStart(4,'0'),rect:{x:30,y:650,width:200,height:20}}]}))});
async function inspect(source:OcrDocumentResult){
 const started=performance.now(),out=await exportOcrDocumentDocx(source);
 expect(out.fatal).toBe(false);
 const xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
 expect(out.sourcePageCount).toBe(source.pages.length);
 expect(xml.match(/<w:br\s+w:type="page"\s*\/>|<w:pageBreakBefore\s*\/>/g)?.length??0).toBe(source.pages.length-1);
 const actual=Array.from(xml.matchAll(new RegExp(source.documentFingerprint+'-\\d{4}','g')),m=>m[0]);
 expect(actual).toEqual(source.pages.map(p=>p.blocks[0].text));
 process.stdout.write('DOCX_SCALE '+JSON.stringify({tag:source.documentFingerprint,pages:source.pages.length,elapsedMs:Math.round(performance.now()-started),docxBytes:out.bytes.length})+'\n');
 return actual;
}
describe('industrial Word publication scale (structured source, not OCR recognition timing)',()=>{
 for(const count of [10,158,500])it('cold/warm publication '+count+' pages',async()=>{
  const source=doc(count,'SCALE'+count),before=JSON.stringify(source);
  for(let repeat=0;repeat<3;repeat++){
   const a=await inspect(source),b=await inspect(source);expect(b).toEqual(a);expect(JSON.stringify(source)).toBe(before);
  }
 },120000);
 it('two concurrent conversions never mix their source text',async()=>{
  const [a,b]=await Promise.all([inspect(doc(10,'ALPHA')),inspect(doc(10,'BRAVO'))]);
  expect(a.every(s=>s.startsWith('ALPHA'))).toBe(true);expect(b.every(s=>s.startsWith('BRAVO'))).toBe(true);
 });
 it('cancels during cooperative OCR projection and recovers independently',async()=>{
  const signal=new AbortController();const source=doc(158,'MIDSTOP');
  const pending=exportOcrDocumentDocx(source,undefined,{signal:signal.signal});
  const timer=setTimeout(()=>signal.abort(),0);
  try{await expect(pending).rejects.toMatchObject({code:'OPERATION_CANCELLED'});}finally{clearTimeout(timer);}
  await inspect(doc(10,'MIDRECOVER'));
 });
 it('cancel and recover independently after a pre-aborted request',async()=>{
  const signal=new AbortController();signal.abort();
  await expect(exportOcrDocumentDocx(doc(10,'STOP'),undefined,{signal:signal.signal})).rejects.toMatchObject({code:'OPERATION_CANCELLED'});
  await inspect(doc(10,'RECOVER'));
 });
});
