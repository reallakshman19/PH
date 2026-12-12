import {describe,it,expect} from 'vitest';
import {retryableSourceCells,cellRetryReading,applyCellRetryReading} from '../ocrCellRetry';
import {createOcrTableReviewModel} from '../ocrTableReviewModel';
import type {OcrTableBlock,OcrPageResult,OcrWord} from '../types';
const rect={x:10,y:20,width:100,height:30};
const cell={id:'c',text:'-001.50',confidence:.5,bbox:rect};
const table:OcrTableBlock={id:'t',type:'table',pageIndex:0,rect,rows:[{id:'r',cells:[cell]}],text:cell.text};
const word:OcrWord={id:'w',pageIndex:0,bbox:{x:15,y:25,width:10,height:8},text:'−001.50',normalizedText:'−001.50',confidence:.8};
const page:OcrPageResult={pageNumber:1,pageIndex:0,status:'success',geometryProvenance:'pdf-user-space-v2',words:[word],blocks:[]};
describe('cell retry explicit source ownership',()=>{
 it('CF1 preserves signed literal and leading zeros',()=>expect(cellRetryReading(page,rect)).toBe('−001.50'));
 it('CF2 rejects foreign and crossing words',()=>{expect(cellRetryReading({...page,words:[{...word,pageIndex:1}]},rect)).toBeUndefined();expect(cellRetryReading({...page,words:[{...word,bbox:{...word.bbox,x:0}}]},rect)).toBeUndefined();});
 it('CF3 does not claim unread or unlocated text',()=>{expect(cellRetryReading({...page,words:[]},rect)).toBeUndefined();expect(cellRetryReading({...page,unlocatedText:['other']},rect)).toBeUndefined();});
 it('CF4 requires unique physical identity and proven geometry',()=>{expect(retryableSourceCells({...table,rows:[{id:'r',cells:[cell,cell]}]})).toEqual([]);expect(cellRetryReading({...page,geometryProvenance:undefined},rect)).toBeUndefined();expect(cellRetryReading({...page,words:[word,word]},rect)).toBeUndefined();});
 it('CF5 explicit use changes only the matching cell in draft',()=>{const m=createOcrTableReviewModel(table,{useFirstRowAsHeader:false});const n=applyCellRetryReading(m,'t','c','−001.50');expect(n.rows[0].cells[0].text).toBe('−001.50');expect(m.rows[0].cells[0].text).toBe('-001.50');expect(table.rows[0].cells[0].text).toBe('-001.50');});
 it('GF1 unrelated identity and empty alternate do not modify draft',()=>{const m=createOcrTableReviewModel(table,{useFirstRowAsHeader:false});expect(applyCellRetryReading(m,'other','c','x')).toBe(m);expect(applyCellRetryReading(m,'t','c','')).toBe(m);expect(applyCellRetryReading(m,'t','other','x')).toBe(m);});
 it('GF2 source crop selection does not mutate topology',()=>{const before=JSON.stringify(table);expect(retryableSourceCells(table)).toHaveLength(1);expect(JSON.stringify(table)).toBe(before);});
});
