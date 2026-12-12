import {describe,it,expect} from 'vitest';
import {captureRasterWordEvidence,currentRasterSymbols,cloneRasterWordEvidence,captureRasterLineBaseline,cloneRasterLineBaseline} from './rasterSymbolEvidence';
import type {OcrWord} from '../types';
const nodes=[{text:'F',confidence:97,bbox:{x0:20,y0:30,x1:33,y1:50}},{text:'2',confidence:81,bbox:{x0:34,y0:44,x1:41,y1:55}}];
const transform=[.24,0,0,-.24,10,800] as const;
const evidence=()=>captureRasterWordEvidence('F2',nodes,transform)!;
const word=():OcrWord=>({id:'word',pageIndex:0,text:'F2',normalizedText:'f2',bbox:{x:14.8,y:786.8,width:5.04,height:6},confidence:.9,rasterEvidence:evidence()});
describe('raster source symbol evidence',()=>{
 it('CF1 preserves exact symbol literal, measured bounds and confidence',()=>{const w=word(),s=currentRasterSymbols(w)!;expect(s.map(x=>[x.text,x.confidence])).toEqual([['F',.97],['2',.81]]);expect(s[0].pdfBox.x).toBeCloseTo(14.8);expect(s[0].pdfBox.y).toBeCloseTo(788);});
 it('CF2 rotates/crops without dropping a corner or guessing a baseline',()=>{const e=captureRasterWordEvidence('F2',nodes,[0,.24,.24,0,12,30])!;const s=currentRasterSymbols({...word(),rasterEvidence:e})!;expect(s[0].pdfBox.x).toBeCloseTo(19.2);expect(s[0].pdfBox.y).toBeCloseTo(34.8);expect(s[0].pdfBox.width).toBeCloseTo(4.8);expect(s[0].pdfBox.height).toBeCloseTo(3.12);});
 it('CF3 incomplete or malformed symbols cannot authorize a structured reading',()=>{const e=captureRasterWordEvidence('F2',[nodes[0],{text:'2',bbox:{x0:41,y0:44,x1:34,y1:55}}],transform)!;expect(e.symbols).toHaveLength(1);expect(currentRasterSymbols({...word(),rasterEvidence:e})).toBeUndefined();expect(captureRasterWordEvidence('F2',nodes,[0,0,0,0,0,0])).toBeUndefined();});
 it('CF4 a correction, dictionary substitution or native source cannot reuse incompatible raster evidence',()=>{expect(currentRasterSymbols({...word(),text:'F₂'})).toBeUndefined();expect(currentRasterSymbols({...word(),source:'native-pdf'})).toBeUndefined();expect(currentRasterSymbols({...word(),rasterEvidence:captureRasterWordEvidence('G2',nodes,transform)})).toBeUndefined();});
 it('CF5 OCR baseline estimate remains separate and transforms as an axis',()=>{const b=captureRasterLineBaseline({x0:20,y0:50,x1:60,y1:50},[0,.24,.24,0,12,30])!;expect(b.kind).toBe('ocr-estimate');expect(b.axis).toEqual([0,1]);expect(b.origin[0]).toBeCloseTo(24);expect(b.origin[1]).toBeCloseTo(34.8);expect(captureRasterLineBaseline(undefined,transform)).toBeUndefined();});
 it('GF1 archive cloning preserves evidence without sharing mutable data',()=>{const e=evidence(),c=cloneRasterWordEvidence(JSON.parse(JSON.stringify(e)))!;expect(c).toEqual(e);c.symbols[0].pixelBox.x=900;expect(e.symbols[0].pixelBox.x).toBe(20);expect(cloneRasterWordEvidence({...e,symbols:[null]})).toBeUndefined();});
 it('GF2 missing evidence is advisory; ordinary word remains unchanged',()=>{const w=word(),before=JSON.stringify(w);currentRasterSymbols(w);expect(JSON.stringify(w)).toBe(before);expect(currentRasterSymbols({...w,rasterEvidence:undefined})).toBeUndefined();expect(cloneRasterLineBaseline({kind:'ocr-estimate',origin:[0,0],axis:[0,0]})).toBeUndefined();});
});
