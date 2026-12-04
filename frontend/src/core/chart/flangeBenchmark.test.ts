import { inflateSync } from 'node:zlib';
import { describe,it,expect } from 'vitest';
import { reconstructStraightLines } from './straightChart';
import { newChartDraft,recoverPoint } from './manualChart';
import { intersectCurve } from './vectorChart';
// Bit-exact neutral-pixel mask derived from the supplied 438x272 source
// (SHA256 4a665a8ff5b7c41e93b38f1adbb6ac0b23a491e5c859aabfd8f85b278c72f441).
// Not a redrawn fixture. Predicate: max(R,G,B)<175 && max-min<40.
const mask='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';
describe('CT-B09 source-derived neutral mask',()=>{
 it('recovers five branches and all 42 manually read reference positions',()=>{
  const width=438,height=272,bits=inflateSync(Buffer.from(mask,'base64'));
  expect(bits.length).toBe(width*height/8);
  const data=new Uint8ClampedArray(width*height*4).fill(255);
  for(let i=0;i<width*height;i++)if(bits[i>>3]&(128>>(i%8)))data.fill(0,i*4,i*4+3);
  const curves=reconstructStraightLines({width,height,data},{left:64.49375/437,right:405.506/437,top:62/271,bottom:222.4163/271});
  expect(curves).toHaveLength(5);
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
