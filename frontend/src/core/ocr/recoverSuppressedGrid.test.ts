import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {mergeMixedOcrPage} from './ocrMixedPageResult';
import {reviewedReadingCorrection} from './paddle-page-preview/reviewReadingCorrection';
import {applyOcrCorrectionsToDocument} from './ocrCorrections';
import {exportOcrDocumentDocx} from './export/exportOcrDocumentDocx';
import type {OcrPageResult,OcrTableBlock,OcrWord} from './types';
const box=(column:number)=>({x:20+column*100,y:20,width:100,height:20});
const word=(id:string,text:string,column:number):OcrWord=>({id,text,normalizedText:text,pageIndex:0,confidence:95,bbox:box(column)});
const n=word('native-tag','PS-001',0),a=word('scan-tag','PS-001',0),b=word('scan-value','−12.50',1);
const grid=(id:string,tag:OcrWord,value?:OcrWord):OcrTableBlock=>({id,type:'table',rect:{x:20,y:20,width:200,height:20},wordIds:value?[tag.id,value.id]:[tag.id],
 rows:[{id:id+'-row',cells:[{id:id+'-tag',text:tag.text,bbox:box(0),confidence:95,wordIds:[tag.id]},
 {id:id+'-value',text:value?.text??'',bbox:box(1),confidence:95,wordIds:value?[value.id]:[],...(value?{}:{sourceVisibility:'suppressed' as const})}]}]});
const nativeGrid=grid('native',n),rasterGrid=grid('raster',a,b);
const page=(blocks:OcrTableBlock[],words:OcrWord[]):OcrPageResult=>({pageIndex:0,pageNumber:1,status:'success',geometryProvenance:'pdf-user-space-v2',blocks,words});
const native=page([nativeGrid],[n]),raster=page([rasterGrid],[a,b]);
describe('suppressed physical grid recovery',()=>{
 it('CF: restores only the suppressed signed cell and produces one editable Word table',async()=>{
  const original=JSON.stringify(native),merged=mergeMixedOcrPage(native,raster);
  expect(merged.blocks).toHaveLength(1);
  expect((merged.blocks[0] as OcrTableBlock).rows[0].cells.map(c=>c.text)).toEqual(['PS-001','−12.50']);
  expect(merged.words?.map(w=>w.id)).toEqual(['native-tag','scan-value']);
  expect(merged.words?.[1].blockId).toBe('native');
  const result=await exportOcrDocumentDocx({documentFingerprint:'grid-source',createdAt:'2026-12-11',engineId:'tesseract-js',profileId:'clean-scan',diagnostics:[],pages:[merged]});
  const xml=await(await JSZip.loadAsync(result.bytes)).file('word/document.xml')!.async('string');
  expect(xml.match(/<w:tbl>/g)).toHaveLength(1);expect(xml.split('−12.50')).toHaveLength(2);
  expect(JSON.stringify(native)).toBe(original);
 });
 it('CF: conflicting nonempty anchors remain separate',()=>{
  const wrong=word('wrong','PS-002',0);
  expect(mergeMixedOcrPage(native,page([grid('raster',wrong,b)],[wrong,b])).blocks).toHaveLength(2);
 });
 it('CF: competing physical grid owners remain separate',()=>{
  const duplicate={...rasterGrid,id:'second'};
  expect(mergeMixedOcrPage(native,page([rasterGrid,duplicate],[a,b])).blocks).toHaveLength(3);
 });
 it('GF: a genuine blank native cell is not treated as suppressed',()=>{
  const blank={...nativeGrid,rows:[{...nativeGrid.rows[0],cells:[nativeGrid.rows[0].cells[0],{...nativeGrid.rows[0].cells[1],sourceVisibility:undefined}]}]};
  expect(mergeMixedOcrPage(page([blank],[n]),raster).blocks).toHaveLength(2);
 });
 it('GF: partial recognition does not fill the cell',()=>{
  expect(mergeMixedOcrPage(native,{...raster,status:'partial'}).blocks).toHaveLength(2);
 });
});

it('CF: accepts measured raster ink within the larger native cells and rebinds the recovered line to its editable cell',()=>{
 const aa={...a,bbox:{x:30,y:25,width:45,height:8}},bb={...b,bbox:{x:130,y:25,width:50,height:8},lineId:'r-line'};
 const scanGrid={...rasterGrid,rect:{x:30,y:25,width:150,height:8},rows:[{id:'r',cells:[{...rasterGrid.rows[0].cells[0],bbox:aa.bbox},{...rasterGrid.rows[0].cells[1],bbox:bb.bbox}]}]};
 const result=mergeMixedOcrPage(native,{...page([scanGrid],[aa,bb]),lines:[{id:'r-line',pageIndex:0,wordIds:[bb.id],text:bb.text,bbox:bb.bbox,confidence:95,blockId:'raster'}]});
 expect(result.blocks).toHaveLength(1);expect(result.blocks[0].lineIds).toEqual(['r-line']);expect(result.lines?.[0].blockId).toBe('native');
 const doc={documentFingerprint:'grid-source',createdAt:'2026-12-11',engineId:'tesseract-js' as const,profileId:'clean-scan' as const,diagnostics:[],pages:[result]};
 const correction=reviewedReadingCorrection({raw:doc,current:doc,documentFingerprint:'grid-source',pageIndex:0,corrections:[],id:'fix',pair:{primary:{id:'r-line',text:bb.text,bbox:bb.bbox},alternate:{id:'alt',text:'−12.51',bbox:bb.bbox},agrees:false}})!;
 expect(correction).toMatchObject({targetType:'tableCell',targetId:'native-value'});
 expect((applyOcrCorrectionsToDocument(doc,[correction]).pages[0].blocks[0] as OcrTableBlock).rows[0].cells[1].text).toBe('−12.51');
});
it('CF: rejects a raster token outside the corresponding physical cell even when the matrix boxes match',()=>{
 const displaced={...b,bbox:box(0)};
 expect(mergeMixedOcrPage(native,page([rasterGrid],[a,displaced])).blocks).toHaveLength(2);
});
