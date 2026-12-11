import {describe,it,expect} from 'vitest';
import {sourceFlowImagePair} from './sourceFlowImagePair';
import type {PortableImageBlock} from './types';
const left:PortableImageBlock={type:'image',elementId:'left',pageIndex:0,width:200,height:40};
const right:PortableImageBlock={type:'image',elementId:'right',pageIndex:0,width:100,height:50};
const rects=new Map([['left',{x:70,y:90,width:200,height:40}],['right',{x:300,y:70,width:100,height:50}]]);
describe('source flow verified image row',()=>{
 it('CF1 groups consecutive disjoint images in physical order',()=>expect(sourceFlowImagePair(right,left,rects)).toMatchObject({left,right,tabPt:230}));
 it('CF2 rejects separate physical pages',()=>expect(sourceFlowImagePair(left,{...right,pageIndex:1},rects)).toBeUndefined());
 it('CF3 rejects x overlap',()=>expect(sourceFlowImagePair(left,right,new Map([...rects,['right',{x:250,y:70,width:100,height:50}]]))).toBeUndefined());
 it('CF4 rejects vertical separation',()=>expect(sourceFlowImagePair(left,right,new Map([...rects,['right',{x:300,y:0,width:100,height:30}]]))).toBeUndefined());
 it('CF5 rejects a row exceeding available width',()=>expect(sourceFlowImagePair(left,{...right,width:300},rects)).toBeUndefined());
 it('GF1 retains captioned and authored images',()=>{expect(sourceFlowImagePair(left,{...right,caption:'Caption'},rects)).toBeUndefined();expect(sourceFlowImagePair(left,right,undefined)).toBeUndefined();});
 it('GF2 does not mutate blocks or measurements',()=>{const before=JSON.stringify([left,right,[...rects]]);sourceFlowImagePair(left,right,rects);expect(JSON.stringify([left,right,[...rects]])).toBe(before);});
});
