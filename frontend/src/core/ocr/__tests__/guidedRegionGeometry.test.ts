import { describe,expect,it } from 'vitest';
import { guidedCropBounds,isContainedNativeItem,nativeTextInTableCell,requiresRegionWordReview } from '../guidedRegionGeometry';
import type { OcrWord } from '../types';
import { parseSourceRegion } from '@/core/engineering-workspace/sourceRegions';

describe('guided OCR region geometry and review',()=>{
  it('inverts a rotated viewport with a nonzero crop origin and refuses a selection beyond the view',()=>{
    const viewport={width:400,height:600,
      convertToPdfPoint:(x:number,y:number)=>[y+30,x+50],
      convertToViewportRectangle:()=>[]};
    expect(guidedCropBounds(viewport,{x:20,y:45,width:60,height:90})).toEqual({x:75,y:70,width:90,height:60});
    expect(()=>guidedCropBounds(viewport,{x:399,y:10,width:4,height:10})).toThrow(/outside/);
  });
  it('keeps whole native text items and refuses any estimated slicing of crossing items',()=>{
    const scope={x:20,y:30,width:90,height:80};
    const item={str:'left right',transform:[1,0,0,12,30,42],width:60,height:12};
    expect(isContainedNativeItem(item,scope)).toBe(true);
    expect(isContainedNativeItem({...item,width:100},scope)).toBe(false);
    expect(isContainedNativeItem({...item,width:undefined},scope)).toBe(false);
  });
  it('maps native table text from source pixels and flags OCR numbers even with high confidence',()=>{
    const b={x:20,y:71,width:6,height:6};
    const word=(text:string,x:number):OcrWord=>({id:text,pageIndex:0,text,normalizedText:text,bbox:{...b,x},confidence:1,source:'native-pdf'});
    expect(nativeTextInTableCell([word('12.5',20),word('outside',55)],{x:0,y:0,width:40,height:30},[1,0,0,-1,10,90])).toBe('12.5');
    expect(requiresRegionWordReview({text:'12.5',confidence:0.99})).toBe(true);
    expect(requiresRegionWordReview({text:'kN',confidence:0.99})).toBe(true);
    expect(requiresRegionWordReview({text:'short',confidence:0.4})).toBe(true);
    expect(requiresRegionWordReview({text:'12.5',confidence:1,source:'native-pdf'})).toBe(false);
  });
  it('admits saved OCR profiles without adding a default to older records',()=>{
    const region={id:'region-12345678-1234-1234-1234-123456789abc',pageNumber:1,name:'OCR crop',rect:{x:2,y:2,width:10,height:10},
      view:'unknown',scale:'unknown',lines:'unknown'};
    expect(parseSourceRegion(region)).toEqual(region);
    expect(parseSourceRegion({...region,ocrProfile:'low-contrast'}).ocrProfile).toBe('low-contrast');
    expect(()=>parseSourceRegion({...region,ocrProfile:'auto-upload'})).toThrow(/profile/);
  });
});
