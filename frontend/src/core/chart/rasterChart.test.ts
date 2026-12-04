import { describe,it,expect } from 'vitest';
import { detectPlot,traceColor,detectColors,type Pixels,type RGB } from './rasterChart';
import { parseTick,fitAxis,calibrateLabels } from './autoCalibration';
const plot={left:.1,right:.9,top:.1,bottom:.9};
function image():Pixels{const width=201,height=201,data=new Uint8ClampedArray(width*height*4).fill(255);return {width,height,data};}
function put(p:Pixels,x:number,y:number,c:RGB){p.data.set([...c,255],(y*p.width+x)*4);}
describe('raster chart',()=>{
 it('detects outer plot strokes',()=>{const p=image();for(let i=20;i<=180;i++){put(p,i,20,[0,0,0]);put(p,i,180,[0,0,0]);put(p,20,i,[0,0,0]);put(p,180,i,[0,0,0]);}expect(detectPlot(p)).toEqual(plot);});
 it('recovers colored stroke center without crossing a gap',()=>{const p=image();for(let x=25;x<175;x++){if(x>=90&&x<=100)continue;for(let y=0;y<3;y++)put(p,x,40+Math.floor(x/2)+y,[20,80,200]);}const c=traceColor(p,plot,[20,80,200]);expect(c?.segments.length).toBeGreaterThan(100);expect(c?.segments.every(s=>Math.abs(s.a.x-s.b.x)<.006)).toBe(true);expect(detectColors(p,plot)[0]).toEqual([20,80,200]);});
 it('retains monochrome curves when a coloured markup is present',()=>{const p=image();for(let x=25;x<175;x++){put(p,x,40+Math.floor(x/2),[0,0,0]);put(p,x,60+Math.floor(x/2),[0,0,0]);}for(let y=25;y<175;y++)for(let x=28;x<31;x++)put(p,x,y,[232,177,183]);const candidates=detectColors(p,plot);expect(candidates).toContainEqual([0,0,0]);expect(candidates.some(c=>c[0]-c[1]>45)).toBe(true);});
 it('returns no trace for empty image',()=>expect(traceColor(image(),plot,[20,80,200])).toBeNull());
});
describe('axis fit',()=>{
 it('parses scientific and negative labels',()=>{expect(parseTick('−1.5 × 10^3')).toBe(-1500);expect(parseTick('Flow 50')).toBeNull();});
 it('recovers a log axis',()=>{const a=fitAxis([{p:.1,v:1},{p:.5,v:10},{p:.9,v:100}],'x',plot);expect(a?.axis.scale).toBe('log');expect(a?.count).toBe(3);});
 it('refits noisy consensus ticks across the full observed range',()=>{
  const fit=fitAxis([{p:.101,v:0},{p:.297,v:25},{p:.504,v:50},{p:.699,v:75},{p:.899,v:100},{p:.6,v:999}],'x',plot)!;
  expect(fit.count).toBe(5);expect(fit.axis.scale).toBe('linear');
  const [a,b]=fit.axis.anchors;expect(a?.value).toBe('0');expect(b?.value).toBe('100');
  expect(a?.point.x).toBeCloseTo(0.100400000000,9);expect(b?.point.x).toBeCloseTo(0.899600000000,9);
 });
 it('rejects OCR punctuation artifacts without losing valid grouped thousands',()=>{
  expect(parseTick('18,')).toBeNull();expect(parseTick(',8')).toBeNull();expect(parseTick('38,')).toBeNull();expect(parseTick('1,000')).toBe(1000);
 });
 it('combines alternate tick readings without counting one tick twice',()=>{
  const fit=fitAxis([{p:.1,v:0},{p:.3,v:2},{p:.3,v:20},{p:.5,v:40},{p:.7,v:8},{p:.7,v:60},{p:.9,v:80}],'x',plot)!;
  expect(fit.count).toBe(5);expect(fit.axis.scale).toBe('linear');
  expect(fit.axis.anchors[0]?.value).toBe('0');expect(fit.axis.anchors[1]?.value).toBe('80');
 });
 it('ignores an outlier in four linear ticks',()=>{const a=fitAxis([{p:.1,v:0},{p:.3,v:25},{p:.5,v:999},{p:.7,v:75},{p:.9,v:100}],'x',plot);expect(a?.axis.scale).toBe('linear');expect(a?.count).toBe(4);});
 it('associates labels with bottom and left axes',()=>{const a=calibrateLabels([{text:'0',x:.1,y:.95},{text:'100',x:.9,y:.95},{text:'0',x:.05,y:.9},{text:'200',x:.05,y:.1}],plot);expect(a.x?.axis.anchors[1]?.value).toBe('100');expect(a.y?.axis.anchors[0]?.value).toBe('200');expect(a.x?.ambiguous).toBe(true);});
});
