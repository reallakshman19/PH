import {describe,it,expect} from 'vitest';
import {detectOcrTables} from '../tables/ocrTableDetector';
import type {OcrWord} from '../types';
const schedule=(prefix:string,y:number)=>[['TAG','PRESSURE','TEMP'],[prefix+'01','+12.50','200'],[prefix+'02','−12.50','125']].flatMap((row,r)=>row.map((text,c):OcrWord=>({id:prefix+r+'-'+c,text,normalizedText:text,pageIndex:0,confidence:95,bbox:{x:30+100*c,y:y+r*20,width:40,height:10}})));
describe('independent physical schedule bands',()=>{
 it('CF: does not combine two three-column schedules separated by a large empty band',()=>{
  const words=[...schedule('A',30),...schedule('B',300)];
  const tables=detectOcrTables({words,pageIndex:0,pageWidth:600,pageHeight:800,coordinateOrigin:'top-left'});
  expect(tables).toHaveLength(2);
  expect(tables.map(t=>t.rows.map(r=>r.cells[0].text))).toEqual([['TAG','A01','A02'],['TAG','B01','B02']]);
  expect(new Set(tables.flatMap(t=>t.wordIds)).size).toBe(words.length);
 });
 it('GF: a continuous schedule retains all rows when no discontinuity is witnessed',()=>{
  const words=[...schedule('A',30),...schedule('B',90)];
  const tables=detectOcrTables({words,pageIndex:0,pageWidth:600,pageHeight:800,coordinateOrigin:'top-left'});
  expect(tables).toHaveLength(1);expect(tables[0].rows).toHaveLength(6);
 });
});
