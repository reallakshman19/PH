import {describe,it,expect} from 'vitest';
import {imageOwnedTextForLayout} from './imageRegionOwnership';
import type {OcrPageResult,OcrAnyBlock} from '../types';
const rect={x:10,y:10,width:80,height:80};
const native:OcrAnyBlock={id:'native',type:'paragraph',source:'native-pdf',rect:{x:0,y:100,width:50,height:10},text:'NATIVE'};
const raster:OcrAnyBlock={id:'raster',type:'paragraph',rect:{x:20,y:20,width:20,height:10},text:'001.50',sourceImageOrdinal:0};
const page:OcrPageResult={pageNumber:1,pageType:'mixed',status:'success',blocks:[native,raster],sourceImageRegions:[rect]};
const owners=(p:OcrPageResult,ord=[0])=>[...imageOwnedTextForLayout(p,new Set(ord))];
describe('physical image text projection',()=>{
 it('CF: stale ordinal does not hide text outside the current image',()=>expect(owners({...page,sourceImageRegions:[{...rect,x:200}]})).toEqual([]));
 it('CF: overlapping image placements cannot remove the only editable reading',()=>expect(owners({...page,sourceImageRegions:[rect,rect]},[0,1])).toEqual([]));
 it('CF: tables, equations and native text never disappear due to stale image ordinal',()=>{for(const type of ['table','equation','figure'] as const)expect(owners({...page,blocks:[native,{...raster,type}]})).toEqual([]);expect(owners({...page,blocks:[native,{...raster,source:'native-pdf'}]})).toEqual([]);});
 it('GF: unique successful image with explicit layout dedup preserves prior behavior',()=>expect(owners(page)).toEqual(['raster']));
 it('GF: unsuccessful image crop and scanned-only page retain editable text',()=>{expect(owners(page,[])).toEqual([]);expect(owners({...page,pageType:'scanned'})).toEqual([]);});
});
