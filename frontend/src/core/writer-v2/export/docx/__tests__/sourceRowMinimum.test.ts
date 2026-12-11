import {describe,it,expect} from 'vitest';
import {sourceRowMinimum} from '../sourceRowMinimum';
import type {PortableTableBlock} from '../types';
const block=(height=12,sourceWidth:number|undefined=100):PortableTableBlock=>({type:'table',sourceWidth,rows:[{minHeight:height,cells:[{children:[],style:{borders:{top:{style:'single',width:.5},bottom:{style:'single',width:.5}}}}]}]});
describe('Measured native row centerline budget',()=>{
 it('subtracts shared half strokes',()=>{const b=block();expect(sourceRowMinimum(b,b.rows[0])).toBe(11.5);});
 it('preserves borderless row',()=>{const b=block();b.rows[0].cells[0].style!.borders={};expect(sourceRowMinimum(b,b.rows[0])).toBe(12);});
 it('preserves authored and flow rows',()=>{const b=block();delete b.sourceWidth;expect(sourceRowMinimum(b,b.rows[0])).toBe(12);});
 it('preserves span-only row',()=>{const b=block();b.rows[0].cells[0].rowSpan=2;expect(sourceRowMinimum(b,b.rows[0])).toBe(12);});
 it('cannot emit negative height',()=>{const b=block(.25);expect(sourceRowMinimum(b,b.rows[0])).toBe(.25);});
 it('respects quantized Word border widths',()=>{const b=block();b.rows[0].cells[0].style!.borders!.top!.width=.37;expect(sourceRowMinimum(b,b.rows[0])).toBe(11.5625);});
 it('does not mutate source',()=>{const b=block(),before=JSON.stringify(b);sourceRowMinimum(b,b.rows[0]);expect(JSON.stringify(b)).toBe(before);});
});
