import {describe,it,expect} from 'vitest';
import {detectOcrTables} from './ocrTableDetector';
import type {OcrWord,OcrLine} from '../types';
function fixture(matrix:string[][],pitch:number){
 const words:OcrWord[]=[],lines:OcrLine[]=[];
 matrix.forEach((row,r)=>row.forEach((cell,c)=>{
  const id='line-'+r+'-'+c,y=400-r*pitch;let x=30+c*250;
  const members=cell.split(/\s+/).map((text,i)=>{
   const width=text.length*4;const w:OcrWord={id:id+'-'+i,text,normalizedText:text.toLowerCase(),confidence:95,pageIndex:0,lineId:id,bbox:{x,y,width,height:10}};
   x+=width+3;words.push(w);return w;
  });
  lines.push({id,text:cell,pageIndex:0,confidence:95,wordIds:members.map(w=>w.id),bbox:{x:30+c*250,y,width:x-(30+c*250),height:10}});
 }));
 return {words,lines,pageWidth:600,pageHeight:800,minRows:3};
}
const sentences=[['FIRST NOTES','SECOND NOTES'],['Record the inspection result carefully.','Read the signed pressure value.'],['Check all measured bore dimensions.','Keep the stated clearance unchanged.'],['Retain the original engineering value.','Review the temperature change again.']];
describe('actual OCR failure contrast: independent sentence lanes',()=>{
 it('CF1: separately owned widely spaced sentence lanes are not a whitespace table',()=>expect(detectOcrTables(fixture(sentences,48))).toEqual([]));
 it('GF1: dense sentence-based comparison grid remains available',()=>expect(detectOcrTables(fixture(sentences,15))).toHaveLength(1));
 it('GF2: widely spaced compact signed numeric rows remain an editable matrix',()=>{
  const matrix=[['TAG','PRESSURE'],['A01','-12.50'],['A02','0.0040'],['A03','+23.25']];
  const tables=detectOcrTables(fixture(matrix,48));expect(tables).toHaveLength(1);expect(tables[0].rows.map(r=>r.cells.map(c=>c.text))).toEqual(matrix);
 });
});
