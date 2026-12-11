import {describe,it,expect} from 'vitest';
import {createSourceBlockGeometryMeasurer,measureSourceBlockGeometry} from './sourceBlockGeometry';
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
