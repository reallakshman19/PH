import { inflateSync } from 'node:zlib';
import { describe,it,expect } from 'vitest';
import { gridTickCrops } from './gridTickGeometry';
import { calibrateLabels } from './autoCalibration';
import { flangeNeutralMask,flangePlot } from './fixtures/flangeNeutralMask';
describe('CT-B09 near-axis tick crops',()=>{
 it('finds six tick candidates on each axis and keeps crops outside the plot',()=>{
  const width=438,height=272,bits=inflateSync(Buffer.from(flangeNeutralMask,'base64')),data=new Uint8ClampedArray(width*height*4).fill(255);
  for(let i=0;i<width*height;i++)if(bits[i>>3]&(128>>(i%8)))data.fill(0,i*4,i*4+3);
  const crops=gridTickCrops({width,height,data},flangePlot);
  const x=crops.filter(c=>c.axis==='x'),y=crops.filter(c=>c.axis==='y');
  expect(x).toHaveLength(6);expect(y).toHaveLength(6);
  expect(x.every(c=>c.y>=Math.floor(flangePlot.bottom*height))).toBe(true);
  expect(y.every(c=>c.x+c.width<=Math.ceil(flangePlot.left*width))).toBe(true);
  // Recognized labels from local Tesseract on the original source crops;
  // deliberately omit three unread labels. This is not a browser OCR result.
  const xt=['','20','40','60','80','100'],yt=['10','','6','4','2',''];
  const labels=[...x.map((c,i)=>({text:xt[i],x:c.labelX,y:c.labelY})),...y.map((c,i)=>({text:yt[i],x:c.labelX,y:c.labelY}))];
  const fit=calibrateLabels(labels,flangePlot);
  expect(fit.x?.count).toBe(5);expect(fit.y?.count).toBe(4);
  expect(fit.x?.axis.scale).toBe('linear');expect(fit.y?.axis.scale).toBe('linear');
 });
 it('does not invent grid ticks from blank pixels',()=>{const width=438,height=272;expect(gridTickCrops({width,height,data:new Uint8ClampedArray(width*height*4).fill(255)},flangePlot)).toEqual([]);});
});
