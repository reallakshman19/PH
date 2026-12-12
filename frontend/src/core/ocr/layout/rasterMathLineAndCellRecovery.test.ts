import {describe,it,expect} from 'vitest';
import {remapMathLineBreaks} from '../../writer-v2/export/docx/remapMathLineBreaks';
import {selectUnreadCell} from '../engines/selectUnreadCell';
import type {SourceMathProjection} from '../../document-source/nativeMathProjection';
import type {CellInkEvidence} from '../tables/cellInk';
const before='The measured source is W =mg, and text.';
const start=before.indexOf('W'),end=start+'W =mg'.length;
const projection:SourceMathProjection={text:before,spans:[{start,end,atoms:[{type:'text',text:'W =mg'}]}]};
const cell:CellInkEvidence={box:{x:10,y:20,width:80,height:30},kind:'visible-ink',sampleCount:2000,darkCount:40,minGray:20,maxGray:240};
describe('source literal math wrapping and bounded cell recovery',()=>{
 it('CF1 physical breaks outside math preserve exact span literal',()=>{const after=before.replace('is W','is\nW'),p=remapMathLineBreaks(projection,before,after);expect(p?.text).toBe(after);expect(after.slice(p?.spans[0].start,p?.spans[0].end)).toBe('W =mg');});
 it('CF2 a break inside a mathematical span cannot retain its old projection',()=>expect(remapMathLineBreaks(projection,before,before.replace('W =','W\n='))).toBeUndefined());
 it('CF3 changed source token or stale projection cannot remap',()=>{expect(remapMathLineBreaks(projection,before,before.replace('mg','myg'))).toBeUndefined();expect(remapMathLineBreaks(projection,before+'!',before)).toBeUndefined();});
 it('CF4 chooses a single physically measured unread cell and excludes rules',()=>{const r=selectUnreadCell([{...cell,darkCount:100},cell],2,100,100);expect(r?.cell).toBe(cell);expect(r?.rectangle).toEqual({left:12,top:22,width:76,height:26});});
 it('CF5 quiet/invalid/foreign cell geometry cannot initiate OCR',()=>{expect(selectUnreadCell([{...cell,kind:'quiet-interior'}],2,100,100)).toBeUndefined();expect(selectUnreadCell([cell],2,50,100)).toBeUndefined();expect(selectUnreadCell([cell],NaN,100,100)).toBeUndefined();});
 it('GF1 deterministic selection and input immutability',()=>{const cells=[cell,{...cell,darkCount:200}],snapshot=JSON.stringify(cells);expect(selectUnreadCell(cells,2,100,100)).toEqual(selectUnreadCell(cells,2,100,100));expect(JSON.stringify(cells)).toBe(snapshot);});
 it('GF2 original math evidence unchanged and empty cohort no retry',()=>{const snapshot=JSON.stringify(projection);remapMathLineBreaks(projection,before,before.replace('is W','is\nW'));expect(JSON.stringify(projection)).toBe(snapshot);expect(selectUnreadCell([],2,100,100)).toBeUndefined();});
});
