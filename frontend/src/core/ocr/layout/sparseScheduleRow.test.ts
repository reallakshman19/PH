import {describe,it,expect} from 'vitest';
import {detectOcrTables} from '../tables/ocrTableDetector';
import type {OcrWord} from '../types';
const row=(r:number,values:string[]):OcrWord[]=>values.flatMap((text,c)=>text?[{id:r+'-'+c,text,normalizedText:text,pageIndex:0,confidence:.95,bbox:{x:30+c*100,y:40+r*20,width:40,height:10}}]:[]);
describe('sparse physical schedules',()=>{
 it('CF: retains a bounded single-cell row with blank neighboring cells',()=>{
  const words=[...row(0,['TAG','PRESSURE','TEMP']),...row(1,['P01','12.50','200']),...row(2,['P02','','']),...row(3,['P03','−12.50','125'])];
  const tables=detectOcrTables({words,pageIndex:0,pageWidth:600,pageHeight:800,coordinateOrigin:'top-left'});
  expect(tables).toHaveLength(1);expect(tables[0].rows[2].cells.map(c=>c.text)).toEqual(['P02','','']);expect(tables[0].wordIds).toContain('2-0');
 });
 it('GF: off-lane note remains outside table ownership',()=>{
  const note={...row(2,['NOTE'])[0],bbox:{x:400,y:80,width:40,height:10}};
  const words=[...row(0,['TAG','PRESSURE','TEMP']),...row(1,['P01','12.50','200']),note,...row(3,['P03','−12.50','125'])];
  expect(detectOcrTables({words,pageIndex:0,pageWidth:600,pageHeight:800,coordinateOrigin:'top-left'}).flatMap(t=>t.wordIds)).not.toContain(note.id);
 });
});
