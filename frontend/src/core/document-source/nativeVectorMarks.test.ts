import {describe,it,expect} from 'vitest';
import {buildNativeProseLayout,bindNativeVectorMarks} from './nativeProseLayout';
import {nativeTableRuns} from './nativeTableRuns';
import {projectRectWithAffineTransform} from '../ocr/ocrViewportGeometry';
import type {OcrAffineTransform} from '../ocr/types';
const transform:OcrAffineTransform=[1,0,0,-1,0,842];
const item=(str:string,x:number,y:number,width:number,size=12)=>({str,width,transform:[size,0,0,size,x,y]});
const measure=(items:ReturnType<typeof item>[])=>buildNativeProseLayout(nativeTableRuns(items,0),[],transform,0);
const owners=(items:ReturnType<typeof item>[])=>bindNativeVectorMarks(nativeTableRuns(items,0).map(word=>{const box=projectRectWithAffineTransform(word.bbox,transform);return {word,box,height:box.height,horizontal:true,baseline:842-word.nativeRun.baseline[1]};}));
describe('measured zero-advance vector attachment',()=>{
 it('CF1 a mark preceding its base is rendered after the letter',()=>{const r=measure([item('⃗',100,602.4,0),item('F',100.35,600,7.32)]);expect(r.blocks[0].text).toBe('F⃗');expect(r.words.map(w=>w.text)).toEqual(['⃗','F']);});
 it('CF2 a mark following its base has the same editable reading',()=>expect(measure([item('a',100,600,6),item('⃗',100.2,600.2,0)]).blocks[0].text).toBe('a⃗'));
 it('CF3 a mark cannot attach to an operator or distant letter',()=>expect(owners([item('∑',90,600,8),item('⃗',100,602.4,0),item('F',120,600,7.32)]).size).toBe(0));
 it('CF4 competing bases cannot invent an owner',()=>expect(owners([item('⃗',100,602.4,0),item('F',100.3,600,7),item('G',100.5,600,7)]).size).toBe(0));
 it('CF5 two competing marks cannot be collapsed',()=>expect(owners([item('⃗',100,602.4,0),item('⃗',100.1,602.3,0),item('F',100.3,600,7)]).size).toBe(0));
 it('GF1 source identities and geometry remain unchanged',()=>{const words=nativeTableRuns([item('⃗',100,602.4,0),item('F',100.35,600,7.32)],0);const before=JSON.stringify(words);const r=buildNativeProseLayout(words,[],transform,0);expect(r.words.map(w=>w.id)).toEqual(words.map(w=>w.id));expect(JSON.stringify(words)).toBe(before);});
 it('GF2 ordinary text remains on the original path',()=>expect(measure([item('Hello',50,600,20),item('world',76,600,24)]).blocks[0].text).toBe('Hello world'));
});
