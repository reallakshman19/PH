import { inflateSync } from 'node:zlib';
import { describe,it,expect } from 'vitest';
import { suggestMarkerNames } from './markerSuggestions';
import { reconstructStraightLines } from './straightChart';
import { newChartDraft,recoverPoint } from './manualChart';
import { intersectCurve } from './vectorChart';
// Bit-exact neutral-pixel mask derived from the supplied 438x272 source
// (SHA256 4a665a8ff5b7c41e93b38f1adbb6ac0b23a491e5c859aabfd8f85b278c72f441).
// Not a redrawn fixture. Predicate: max(R,G,B)<175 && max-min<40.
import { flangeNeutralMask as mask,flangePlot } from './fixtures/flangeNeutralMask';
describe('CT-B09 source-derived neutral mask',()=>{
 it.each([438,657,876,1314,1800])('keeps five branches when source is rendered at %i px',width=>{
  const height=Math.round(272*width/438),bits=inflateSync(Buffer.from(mask,'base64')),data=new Uint8ClampedArray(width*height*4).fill(255);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
   const j=Math.floor(y*272/height)*438+Math.floor(x*438/width);
   if(bits[j>>3]&(128>>(j%8)))data.fill(0,(y*width+x)*4,(y*width+x)*4+3);
  }
  const curves=reconstructStraightLines({width,height,data},flangePlot);
  expect(curves).toHaveLength(5);
  const ends=curves.map(c=>c.segments.at(-1)!.b.x*438);
  expect(ends.every((v,i)=>i===0||v<ends[i-1])).toBe(true);
 });

 it('recovers five branches and all 42 manually read reference positions',()=>{
  const width=438,height=272,bits=inflateSync(Buffer.from(mask,'base64'));
  expect(bits.length).toBe(width*height/8);
  const data=new Uint8ClampedArray(width*height*4).fill(255);
  for(let i=0;i<width*height;i++)if(bits[i>>3]&(128>>(i%8)))data.fill(0,i*4,i*4+3);
  const curves=reconstructStraightLines({width,height,data},flangePlot);
  expect(curves).toHaveLength(5);
  // Unknown tiny glyphs must not be declared filled from the center pixel.
  const suggestions=suggestMarkerNames({width,height,data},curves);
  expect(suggestions[curves[3].id]?.startsWith('Filled')??false).toBe(false);
  expect(suggestions[curves[4].id]?.startsWith('Filled')??false).toBe(false);
  const d=newChartDraft(),pt=(x:number,y:number)=>({x:x/width,y:y/height});
  d.x.anchors=[{point:pt(64.8,223.5),value:'0'},{point:pt(406,221.7),value:'100000'}];
  d.y.anchors=[{point:pt(64.8,223.5),value:'0'},{point:pt(64.8,63.5),value:'10000'}];
  // Ordered by visible line, not an invented engineering legend.
  const reference=[{start:15000,y:[9250,8200,7150,6150,5100,4050,3000,2000,950]},
   {start:5000,y:[9700,8650,7600,6550,5550,4500,3450,2450,1400,350]},
   {start:0,y:[9050,8000,6950,5950,4900,3850,2850,1800,750]},
   {start:0,y:[7350,6350,5300,4300,3250,2250,1200,200]},
   {start:0,y:[5700,4700,3650,2600,1600,550]}];
  const errors:number[]=[];
  reference.forEach((r,i)=>r.y.forEach((expected,j)=>{
   const hits=intersectCurve(curves[i],d,'x',r.start+j*5000);
   expect(hits).toHaveLength(1);
   const y=recoverPoint(d,hits[0].point).y;
   expect(y).not.toBeNull();errors.push(Math.abs(y!-expected));
  }));
  expect(errors).toHaveLength(42);
  expect(Math.max(...errors)).toBeLessThan(65);
  expect(errors.reduce((s,e)=>s+e,0)/errors.length).toBeLessThan(25);
 });
});
