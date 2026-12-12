import {describe,it,expect} from 'vitest';
import {resolveNormalizedCell,cloneNumericCellAlternative,type CellTarget,type CropReading} from './normalizedCellEvidence';
import {fractionLineOwner} from './fractionLineOwner';
import type {OcrLine} from '../types';
const cell:CellTarget={cell:{box:{x:0,y:0,width:100,height:40},kind:'visible-ink',sampleCount:1000,darkCount:30,minGray:0,maxGray:255},rectangle:{left:2,top:2,width:96,height:36},originalText:'123'};
const crop={x:10,y:10,width:30,height:12};
const read=(scale:number,text='1.23'):CropReading=>({scale,pad:0,text,confidence:90,words:[{text,confidence:90,bbox:{x0:0,y0:0,x1:30*scale,y1:12*scale},symbols:[...text].map((text,i)=>({text,bbox:{x0:i*5*scale,y0:0,x1:(i*5+3)*scale,y1:8*scale}}))}]});
const reads=[read(2),read(4)],line:OcrLine={id:'tess-line-0-2',pageIndex:0,text:'x = 3',wordIds:['w'],bbox:{x:0,y:0,width:10,height:5},confidence:.9};
const normal=(s:string)=>s.replace(/\s+/g,' ').trim();
describe('normalized numeric cells and fraction source identity',()=>{
 it('CF1 observed decimal only, source digits preserved',()=>expect(resolveNormalizedCell(cell,crop,reads,()=>true).alternative?.text).toBe('1.23'));
 it('CF2 no separator ink cannot insert a decimal',()=>expect(resolveNormalizedCell(cell,crop,reads,()=>false)).toEqual({}));
 it('CF3 one preparation or conflicting literal cannot repair',()=>{expect(resolveNormalizedCell(cell,crop,[read(2)],()=>true)).toEqual({});expect(resolveNormalizedCell(cell,crop,[read(2),read(4,'1.24')],()=>true)).toEqual({});});
 it('CF4 reject nonnumeric missing reading and out-of-cell geometry',()=>{expect(resolveNormalizedCell({...cell,originalText:undefined},crop,[read(2,'sin 0'),read(4,'sin 0')])).toEqual({});expect(resolveNormalizedCell(cell,{...crop,x:-1},reads,()=>true)).toEqual({});});
 it('CF5 exact recognition ordinal survives whitespace canonicalization, not altered literal or duplicate identity',()=>{expect(fractionLineOwner([line],0,1,'x  = 3',normal)).toBe(line);expect(fractionLineOwner([line],0,1,'x = 4',normal)).toBeUndefined();expect(fractionLineOwner([line,line],0,1,'x = 3',normal)).toBeUndefined();});
 it('GF1 preserve evidence and deep clone',()=>{const a=resolveNormalizedCell(cell,crop,reads,()=>true).alternative!;const c=cloneNumericCellAlternative(a)!;c.observations[0].dot.x++;expect(c.observations[0].dot.x).not.toBe(a.observations[0].dot.x);});
 it('GF2 absent or foreign ordinal does not text-search another owner',()=>{expect(fractionLineOwner([line],0,0,line.text,normal)).toBeUndefined();expect(fractionLineOwner([line],1,1,line.text,normal)).toBeUndefined();expect(cloneNumericCellAlternative(null)).toBeUndefined();});
});
