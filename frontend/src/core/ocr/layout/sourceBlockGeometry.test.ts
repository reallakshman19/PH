import {describe,it,expect} from 'vitest';
import {createSourceBlockGeometryMeasurer,measureSourceBlockGeometry} from './sourceBlockGeometry';
import {cloneNativeLineBaseline} from '../ocrViewportGeometry';
import type {OcrPageResult,OcrAnyBlock} from '../types';
const a:OcrAnyBlock={id:'a',type:'paragraph',rect:{x:30,y:500,width:120,height:20},lineIds:['a1','a2'],text:'First\nSecond'};
const b:OcrAnyBlock={id:'b',type:'paragraph',rect:{x:230,y:500,width:120,height:20},text:'Other column'};
const page:OcrPageResult={pageIndex:0,pageNumber:1,status:'success',geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,600],
 blocks:[a,b],lines:[{id:'a1',text:'First',pageIndex:0,wordIds:[],confidence:1,bbox:{x:30,y:512,width:80,height:8}},
 {id:'a2',text:'Second',pageIndex:0,wordIds:[],confidence:1,bbox:{x:30,y:500,width:90,height:8}}]};
describe('shared source layout measurements',()=>{
 it('preserves measured lane and pitch when reusing one physical page index',()=>{
  const before=JSON.stringify(page),measure=createSourceBlockGeometryMeasurer(page),rect={x:30,y:80,width:120,height:20};
  expect(measure(a,rect)).toEqual({...rect,laneRight:230,linePitch:12,lineCount:2,lineInkHeight:8});
  expect(measure(a,rect)).toEqual(measureSourceBlockGeometry(page,a,rect));
  expect(JSON.stringify(page)).toBe(before);
 });
 it('does not invent a lane on unmeasured geometry',()=>{
  const rect={x:30,y:80,width:120,height:20};
  expect(createSourceBlockGeometryMeasurer({...page,viewportTransform:undefined})(a,rect)).toBe(rect);
 });
});

describe('native baseline custody',()=>{
 const block:OcrAnyBlock={...a,source:'native-pdf'};
 const observed:OcrPageResult={...page,blocks:[block,b],lines:[
  {...page.lines![0],source:'native-pdf',blockId:'a',bbox:{x:30,y:512,width:80,height:10},nativeBaseline:{origin:[30,512],axis:[1,0]}},
  {...page.lines![1],source:'native-pdf',blockId:'a',bbox:{x:30,y:500,width:90,height:8},nativeBaseline:{origin:[30,500],axis:[1,0]}}
 ]};
 const rect={x:30,y:78,width:120,height:22};
 const measure=(p:OcrPageResult)=>measureSourceBlockGeometry(p,block,rect);
 it('CF1: different ink heights do not alter measured baseline pitch',()=>expect(measure(observed).linePitch).toBe(12));
 it('CF2: rejects a foreign block owner',()=>expect(measure({...observed,lines:[observed.lines![0],{...observed.lines![1],blockId:'foreign'}]}).linePitch).toBeUndefined());
 it('CF3: rejects foreign physical page',()=>expect(measure({...observed,lines:[observed.lines![0],{...observed.lines![1],pageIndex:1}]}).linePitch).toBeUndefined());
 it('CF4: partial or invalid native evidence does not assert a baseline pitch',()=>{
  expect(measure({...observed,lines:[observed.lines![0],{...observed.lines![1],nativeBaseline:undefined}]}).linePitch).toBeUndefined();
  expect(measure({...observed,lines:[observed.lines![0],{...observed.lines![1],nativeBaseline:{origin:[30,NaN],axis:[1,0]}}]}).linePitch).toBeUndefined();
 });
 it('CF5: reversed baseline order does not invent positive pitch',()=>expect(measure({...observed,lines:[{...observed.lines![0],nativeBaseline:{origin:[30,490],axis:[1,0]}},observed.lines![1]]}).linePitch).toBeUndefined());
 it('GF1: legacy geometry retains original envelope pitch',()=>expect(measure({...observed,lines:observed.lines!.map(l=>({...l,nativeBaseline:undefined}))}).linePitch).toBe(14));
 it('GF2: source records remain unchanged and nonhorizontal projections do not assert baseline pitch',()=>{
  const before=JSON.stringify(observed);measure(observed);expect(JSON.stringify(observed)).toBe(before);
  expect(measure({...observed,viewportTransform:[0,1,1,0,0,0]}).linePitch).toBeUndefined();
 });
});

describe('baseline custody across existing projections',()=>{
 it('detaches nested measurement arrays and rejects malformed evidence',()=>{
  const input={origin:[12,34],axis:[1,0]};
  const out=cloneNativeLineBaseline(input)!;
  out.origin[0]=0;out.axis[0]=0;
  expect(input).toEqual({origin:[12,34],axis:[1,0]});
  for(const value of [null,{origin:[1],axis:[1,0]},{origin:[1,2],axis:[0,0]},{origin:[Infinity,2],axis:[1,0]}])
   expect(cloneNativeLineBaseline(value)).toBeUndefined();
 });
 it('declines ambiguous line claims and legacy geometry instead of borrowing baselines',()=>{
  const block:OcrAnyBlock={...a,source:'native-pdf'};
  const lines=page.lines!.map((l,i)=>({...l,source:'native-pdf' as const,blockId:'a',nativeBaseline:{origin:[30,512-i*12] as [number,number],axis:[1,0] as [number,number]}}));
  const observed={...page,blocks:[block,b],lines};
  const rect={x:30,y:80,width:120,height:20};
  const pitch=(p:OcrPageResult)=>measureSourceBlockGeometry(p,block,rect).linePitch;
  expect(pitch(observed)).toBe(12);
  expect(pitch({...observed,lines:[...lines,lines[0]]})).toBeUndefined();
  expect(pitch({...observed,blocks:[block,{...b,lineIds:['a1']}]})).toBeUndefined();
  expect(pitch({...observed,geometryProvenance:undefined})).toBeUndefined();
 });
});

describe('exclusive measured line advance custody',()=>{
 const block:OcrAnyBlock={...a,source:'native-pdf'};
 const observed:OcrPageResult={...page,blocks:[block,b],lines:page.lines!.map((line,i)=>({...line,source:'native-pdf' as const,blockId:'a',nativeBaseline:{origin:[30,512-i*12],axis:[1,0]}}))};
 const rect={x:30,y:80,width:120,height:20};
 const read=(p:OcrPageResult,target=block)=>measureSourceBlockGeometry(p,target,rect).lineAdvances;
 it('CF: retains the distinct measured advance in physical source order',()=>expect(read(observed)).toEqual([{text:'First',width:80},{text:'Second',width:90}]));
 it('CF: rejects changed text, competing owner and foreign page',()=>{
  expect(read(observed,{...block,text:'Changed\nSecond'})).toBeUndefined();
  expect(read({...observed,blocks:[block,{...b,lineIds:['a1']}]})).toBeUndefined();
  expect(read({...observed,lines:[observed.lines![0],{...observed.lines![1],pageIndex:1}]})).toBeUndefined();
 });
 it('CF: a different line start cannot be distributed as ordinary spaces',()=>{
  const second=observed.lines![1];
  expect(read({...observed,lines:[observed.lines![0],{...second,bbox:{...second.bbox,x:35}}]})).toBeUndefined();
 });
});
