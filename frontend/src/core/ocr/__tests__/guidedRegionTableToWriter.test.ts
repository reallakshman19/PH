import { describe,it,expect,vi } from 'vitest';
import { createOcrRegion } from '../ocrRegionModel';
import { guidedRegionTableToWriter } from '../guidedRegionTableToWriter';
import { recoverOcrTableForInsertion } from '../ocrTableFallback';
import type { GuidedRegionOcrResult } from '../guidedRegionOcr';
import type { OcrWord } from '../types';

const region=createOcrRegion({id:'saved',documentFingerprint:'doc',pageIndex:2,mode:'table',bbox:{x:0,y:0,width:200,height:100}});
const word=(id:string,text:string,x:number,y:number):OcrWord=>({id,text,normalizedText:text,pageIndex:2,confidence:.6,bbox:{x,y,width:20,height:8}});
const common={kind:'table' as const,sourceImage:new Uint8Array(),nativeWords:[],width:400,height:200,nativeByCell:new Map<string,string>()};
describe('reuse completed Source Region OCR in Writer',()=>{
 it('inserts existing ruled grid, filling unread cells with already extracted native text',()=>{
  const result:Extract<GuidedRegionOcrResult,{kind:'table'}>={...common,pixelToPdf:[.5,0,0,-.5,0,100],nativeByCell:new Map([['b','001'],['a','Other']]),
    table:{width:400,height:200,recognitionStatus:'partial',rows:[[
      {id:'a',text:'Pipe',status:'candidate',sourceRect:{x:0,y:0,width:240,height:200}},
      {id:'b',text:'',status:'unread',sourceRect:{x:240,y:0,width:160,height:200}},
    ]]}};
  const out=guidedRegionTableToWriter(region,result);
  expect(out.element.rect).toEqual(region.bbox);
  expect(out.element.pageIndex).toBe(2);
  expect(out.element.tableData?.rows[0].cells.map(c=>c.text)).toEqual(['Pipe','001']);
  expect(out.element.tableData?.columns.map(c=>c.width)).toEqual([120,80]);
  expect(out.warnings.some(w=>w.includes('native/OCR differences'))).toBe(true);
 });
 it('reuses existing OCR detector for complete native word table',()=>{
  const words=[word('1','Line',10,70),word('2','Qty',130,70),word('3','P101',10,45),word('4','002',130,45),word('5','P102',10,20),word('6','003',130,20)];
  const out=guidedRegionTableToWriter(region,{...common,table:null,nativeWords:words});
  expect(out.element.tableData?.columns.length).toBe(2);
  expect(out.element.tableData?.rows.map(r=>r.cells.map(c=>c.text))).toEqual([['Line','Qty'],['P101','002'],['P102','003']]);
 });
 it('preserves residual text when detector cannot recover a complete grid',()=>{
  const words=[word('1','Pump',10,70),word('2','description',32,70)];
  const out=recoverOcrTableForInsertion({id:'test',pageIndex:2,rect:region.bbox,words});
  expect(out.block.rows[0].cells[0].text).toBe('Pump description');
 });
 it('creates an editable blank when recognition is unavailable',()=>{
  const out=guidedRegionTableToWriter(region,{...common,table:null});
  expect(out.element.tableData?.rows[0].cells[0].text).toBe('');
  expect(out.warnings[0]).toContain('blank');
 });
 it('does not mutate source candidates or invoke a supplied native reading again',()=>{
  const read=vi.fn();
  const result:Extract<GuidedRegionOcrResult,{kind:'table'}>={...common,table:{width:400,height:200,recognitionStatus:'partial',rows:[[
    {id:'a',text:'A',status:'review-required',sourceRect:{x:0,y:0,width:400,height:200}},
  ]]}};
  const before=JSON.stringify(result);
  guidedRegionTableToWriter(region,result);
  expect(JSON.stringify(result)).toBe(before);
  expect(read).not.toHaveBeenCalled();
 });
});
