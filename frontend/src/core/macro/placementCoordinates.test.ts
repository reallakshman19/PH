import { describe,expect,it } from 'vitest';
import { capturePlacement,placementPreview,type PlacementViewport } from './placementCoordinates';
const normal:PlacementViewport={width:400,height:600,convertToPdfPoint:(x,y)=>[x,600-y],convertToViewportPoint:(x,y)=>[x,600-y]};
const rotated:PlacementViewport={width:600,height:400,convertToPdfPoint:(x,y)=>[y,x],convertToViewportPoint:(x,y)=>[y,x]};
describe('workflow placement coordinates',()=>{
  it('maps text baseline and top-origin rectangles correctly',()=>{
    expect(capturePlacement(normal,600,{x:.25,y:.25},{x:.5,y:.5},true)).toEqual({x:100,y:450});
    expect(capturePlacement(normal,600,{x:.25,y:.25},{x:.5,y:.5},false)).toEqual({x:100,y:150,width:100,height:150});
  });
  it('round trips a rotated viewport rather than using screen pixels as PDF points',()=>{
    const result=capturePlacement(rotated,600,{x:.25,y:.25},{x:.5,y:.5},false);
    expect(result).toEqual({x:100,y:300,width:100,height:150});
    const preview=placementPreview(rotated,600,result,false);
    expect(preview.start).toEqual({x:.5,y:.25});
    expect(preview.end).toEqual({x:.25,y:.5});
  });
});
