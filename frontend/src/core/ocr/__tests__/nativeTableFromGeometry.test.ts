import { describe,it,expect } from 'vitest';
import { OPS } from 'pdfjs-dist';
import { nativeTableFromGeometry } from '../nativeTableFromGeometry';
import { importOcrTable } from '../ocrTableImport';
import type { OcrWord,OcrAffineTransform } from '../types';

const rule=(x1:number,y1:number,x2:number,y2:number)=>[OPS.stroke,[new Float32Array([0,x1,y1,1,x2,y2])],[Math.min(x1,x2),Math.min(y1,y2),Math.max(x1,x2),Math.max(y1,y2)]];
const rect={x:10,y:20,width:120,height:80};
const argsArray=[rule(10,20,130,20),rule(10,60,130,60),rule(10,100,130,100),
  rule(10,20,10,100),rule(70,20,70,100),rule(130,20,130,100)];
const operators={fnArray:argsArray.map(()=>OPS.constructPath),argsArray};
const word=(id:string,text:string,x:number,y:number):OcrWord=>({id,text,normalizedText:text,pageIndex:0,confidence:1,bbox:{x,y,width:12,height:8}});
const words=[word('a','A',20,80),word('b','001',80,80),word('c','B',20,40),word('d','002',80,40)];
describe('native PDF table adapter reuses the CAD extractor',()=>{
 it('imports nonzero-origin rules and every native value exactly once',()=>{
  const transform:OcrAffineTransform=[1,0,0,-1,-10,100];
  const block=nativeTableFromGeometry({operators,transform,rect,words,pageIndex:0})!;
  expect(block).toBeDefined();
  const data=importOcrTable(block).data;
  expect(data.rows.map(r=>r.cells.map(c=>c.text))).toEqual([['A','001'],['B','002']]);
  expect(data.columns.map(c=>c.width)).toEqual([60,60]);
 });
 it('uses display axes on rotated pages without losing native values',()=>{
  const block=nativeTableFromGeometry({operators,transform:[0,1,1,0,-20,-10],rect,words,pageIndex:0})!;
  expect(block).toBeDefined();
  expect(importOcrTable(block).data.rows.flatMap(r=>r.cells.map(c=>c.text)).sort()).toEqual(['001','002','A','B']);
 });
 it('leaves the existing fallback available for missing geometry or words outside the ruled grid',()=>{
  expect(nativeTableFromGeometry({operators:{fnArray:[],argsArray:[]},transform:[1,0,0,-1,0,100],rect,words,pageIndex:0})).toBeUndefined();
  expect(nativeTableFromGeometry({operators,transform:[1,0,0,-1,0,100],rect,words:[...words,word('outside','Outside',150,80)],pageIndex:0})).toBeUndefined();
 });
});
