import {describe,it,expect} from 'vitest';
import {measureCaptionedRaster} from './captionedRasterMeasurement';

const band={x:8,y:8,width:20,height:20};
function paint(){
 const rgba=new Uint8ClampedArray(40*40*4).fill(255);
 for(let y=12;y<20;y++)for(let x=12;x<20;x++)rgba.fill(0,(y*40+x)*4,(y*40+x)*4+3);
 return rgba;
}
describe('captioned raster measurement',()=>{
 it('measures actual visible graphic bounds',()=>expect(measureCaptionedRaster(paint(),40,40,band,[],1)?.rect).toEqual({x:11,y:11,width:10,height:10}));
 it('retains original projection for unowned external ink',()=>{
  const rgba=paint();for(let x=1;x<8;x++)rgba.fill(0,(40+x)*4,(40+x)*4+3);
  expect(measureCaptionedRaster(rgba,40,40,band,[],1)).toBeUndefined();
 });
 it('never alters the input raster',()=>{
  const rgba=paint(),original=rgba.slice();measureCaptionedRaster(rgba,40,40,band,[],1);expect(rgba).toEqual(original);
 });
});
