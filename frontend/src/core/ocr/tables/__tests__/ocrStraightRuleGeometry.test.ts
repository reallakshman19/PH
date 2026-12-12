import { describe,expect,it } from 'vitest';
import { ruledTableFromGeometry } from '../../nativeTableFromGeometry';
import { guidedRegionTableToWriter } from '../../guidedRegionTableToWriter';
import { createOcrRegion } from '../../ocrRegionModel';
import type { OcrWord } from '../../types';
import { detectRuledTableGrid } from '../../verified-table/verifiedTableGeometry';
import { sampleVerifiedTableGray } from '../../verified-table/verifiedTableSampling';
import { groupLocalRuleFrames,findStraightRuleLines,straightRuleAxes,isBoundedStraightRuleGrid,hasStraightRuleEvidence } from '../ocrStraightRuleGeometry';
import { partitionRuledComponents } from '../../../../../packages/table-pro/src/ruledComponents.js';

const width=4754,height=420;
const x=[24,214,610,915,1248,1540,1830,2194,2574,2924,3334,3734,4114,4434,4728];
const y=[8,45,88,130,176,222,268,314,360,412];
const rect={x:0,y:0,width,height};
const transform=[1,0,0,-1,0,height] as const;
function lineList(missingOuterRule=false) {
  const pixels=new Uint8Array(width*height).fill(255);
  for(const edge of y){
    if(missingOuterRule&&edge===y[0])continue;
    // The first half of the heading owns two logical rows; only the
    // second half has an inner horizontal boundary at y[2].
    const start=edge===y[2]?x[7]:x[0];
    for(let row=edge;row<edge+4;row++)pixels.fill(0,row*width+start,row*width+x.at(-1)!+4);
  }
  for(const [col,edge] of x.entries()){
    // Full-width title above both halves of the tiered headings. The
    // right-hand columns begin on the last heading tier.
    const start=col===0||col===x.length-1?y[0]:col===7?y[1]:y[3];
    for(let p=start;p<=y.at(-1)!+3;p++)pixels.fill(0,p*width+edge,p*width+edge+4);
  }
  const word=(text:string,col:number,row:number):OcrWord=>({
    bbox:{x:x[col]+20,y:height-y[row]-25,width:80,height:12},
    id:`r${row}-c${col}`,text,normalizedText:text,confidence:.91,pageIndex:0,
  });
  const words=[word('LINE LIST',0,0),word('IDENTIFIERS',0,1),word('DESIGN CONDITIONS',7,1),word('PRESSURE AND TEMPERATURE',7,2)];
  for(let r=3;r<y.length-1;r++)for(let c=0;c<x.length-1;c++)words.push(word(c===2?`00${r}`:`R${r}C${c}`,c,r));
  return {pixels,words};
}
function draft(pixels:Uint8Array,words:OcrWord[]){
  return ruledTableFromGeometry({ region:rect, transform, lines:findStraightRuleLines({ pixels, width, height }),
    words, tolerance:1.6, source:'ocr-straight-rules', pageIndex:0 });
}
describe('wide straight ruled table recovery',()=>{
  it('keeps exact data and two-tier merged headings when the curved reader cannot detect the grid',()=>{
    const {pixels,words}=lineList();
    const h=Math.round(height*850/width);
    expect(detectRuledTableGrid(sampleVerifiedTableGray(pixels,width,height,850,h),850,h)).toBeUndefined();
    const block=draft(pixels,words)!;
    expect(block).toMatchObject({source:'ocr-straight-rules',verificationStatus:'draft'});
    expect(block.rows).toHaveLength(9);
    expect(block.rows[0].cells[0]).toMatchObject({text:'LINE LIST',colSpan:14});
    expect(block.rows[1].cells[0]).toMatchObject({text:'IDENTIFIERS',colSpan:7,rowSpan:2});
    expect(block.rows[1].cells[1]).toMatchObject({text:'DESIGN CONDITIONS',colSpan:7});
    expect(block.rows[2].cells[0]).toMatchObject({text:'PRESSURE AND TEMPERATURE',colSpan:7});
    expect(block.rows.flatMap(r=>r.cells.map(c=>c.text)).filter(Boolean)).toEqual(words.map(w=>w.text));
    expect(block.wordIds).toEqual(words.map(w=>w.id));
    const region=createOcrRegion({id:'wide-table',documentFingerprint:'doc',pageIndex:0,mode:'table',bbox:rect});
    const {element}=guidedRegionTableToWriter(region,{kind:'table',table:null,recoveredTable:block,
      nativeByCell:new Map(),nativeWords:[],fallbackWords:words,sourceImage:new Uint8Array(),width,height});
    expect(element.tableData?.columns).toHaveLength(14);
    expect(element.tableData?.rows[1].cells[0]).toMatchObject({colSpan:7,rowSpan:2});
    expect(element.tableData?.rows[3].cells[2].text).toBe('003');
  });
  it('does not promote an unframed table or discard detached text to manufacture a success',()=>{
    const unframed=lineList(true);
    expect(draft(unframed.pixels,unframed.words)).toBeUndefined();
    const {pixels,words}=lineList();
    const outside={...words[0],id:'outside',bbox:{x:1,y:height-25,width:4,height:12}};
    expect(draft(pixels,[outside,...words])).toBeUndefined();
    expect(draft(new Uint8Array(width*height).fill(255),words)).toBeUndefined();
  });
});

describe('short physical ruled frames on full-page rasters',()=>{
 function fixture(kind:'short'|'tall'|'dual'|'no-vertical'|'missing-edge'|'disconnected'|'two-horizontal',scale=1,stroke=2){
  const width=1000*scale,height=1500*scale,pixels=new Uint8Array(width*height).fill(255);
  const h=(y:number,x0:number,x1:number)=>{for(let row=y*scale;row<y*scale+stroke*scale;row++)pixels.fill(0,row*width+x0*scale,row*width+x1*scale+stroke*scale);};
  const v=(x:number,y0:number,y1:number)=>{for(let y=y0*scale;y<=y1*scale;y++)pixels.fill(0,y*width+x*scale,y*width+x*scale+stroke*scale);};
  const grid=(y:number,dy:number)=>{
   for(const yy of kind==='two-horizontal'?[y,y+dy]:[y,y+dy/4,y+dy/2,y+dy])h(yy,200,800);
   if(kind!=='no-vertical')for(const x of kind==='missing-edge'?[200,500]:[200,500,800])v(x,kind==='disconnected'?y+20:y,kind==='disconnected'?y+35:y+dy);
  };
  grid(400,kind==='tall'?320:120);if(kind==='dual')grid(1000,320);
  return {width,height,pixels};
 }
 function grids(input:ReturnType<typeof fixture>){
  return partitionRuledComponents(findStraightRuleLines(input),1.6).filter(component=>{
   const {x,y}=straightRuleAxes(component.lines,1.6);
   return isBoundedStraightRuleGrid(component.lines,1.6)&&hasStraightRuleEvidence(component.lines,x,y,component.region,1.6);
  });
 }
 it('CF1 recovers a short full frame that is below the whole-page vertical threshold',()=>expect(grids(fixture('short'))).toHaveLength(1));
 it('CF2 preserves the measured geometry at a different raster scale',()=>{
  const a=grids(fixture('short'))[0].region,b=grids(fixture('short',2))[0].region;
  for(const key of ['x','y','width','height'] as const)expect(Math.abs(a[key]-b[key]/2)).toBeLessThanOrEqual(2);
 });
 it('CF3 does not invent vertical boundaries from horizontal lines',()=>expect(grids(fixture('no-vertical'))).toHaveLength(0));
 it('CF4 rejects a missing outer edge and disconnected inner rules',()=>{
  expect(grids(fixture('missing-edge'))).toHaveLength(0);expect(grids(fixture('disconnected'))).toHaveLength(0);
 });
 it('CF5 rejects two unrelated horizontal rules',()=>expect(grids(fixture('two-horizontal'))).toHaveLength(0));
 it('GF1 preserves a tall frame and recovers a separate short frame with the same x bounds',()=>{
  expect(grids(fixture('tall'))).toHaveLength(1);expect(grids(fixture('dual'))).toHaveLength(2);
 });
 it('GF2 thin printed rules and source pixel immutability',()=>{
  const f=fixture('short',1,1),before=f.pixels.slice();expect(grids(f)).toHaveLength(1);expect(f.pixels).toEqual(before);
 });
});

describe('short internal dividers in established physical frames',()=>{
 function fixture(kind:'merged'|'disconnected'|'one-end'|'no-extra'|'two-axes',scale=1,stroke=2){
  const width=1000*scale,height=1500*scale,pixels=new Uint8Array(width*height).fill(255);
  const h=(y:number)=>{for(let row=y*scale;row<y*scale+stroke*scale;row++)pixels.fill(0,row*width+200*scale,row*width+800*scale+stroke*scale);};
  const v=(x:number,y0:number,y1:number)=>{for(let y=y0*scale;y<=y1*scale;y++)pixels.fill(0,y*width+x*scale,y*width+x*scale+stroke*scale);};
  for(const y of [400,480,530,600])h(y);
  for(const x of [200,350,800])v(x,400,600);
  if(kind==='merged'||kind==='two-axes')v(550,480,600);
  if(kind==='two-axes')v(650,480,600);
  if(kind==='disconnected')v(550,487,593);
  if(kind==='one-end')v(550,480,593);
  return {width,height,pixels};
 }
 function verticals(input:ReturnType<typeof fixture>){
  const parts=partitionRuledComponents(findStraightRuleLines(input),1.6);
  expect(parts).toHaveLength(1);
  return parts[0].lines.filter(l=>l.x1===l.x2).sort((a,b)=>a.x1-b.x1);
 }
 it('CF1 recovers the observed short divider without adding a line through the merged header',()=>{
  const lines=verticals(fixture('merged'));expect(lines).toHaveLength(4);
  expect(lines[2].y1).toBeGreaterThan(470);expect(lines[2].y2).toBeGreaterThanOrEqual(600);
 });
 it('CF2 preserves the physical divider at a second raster scale',()=>{
  const a=verticals(fixture('merged')),b=verticals(fixture('merged',2));
  expect(b).toHaveLength(4);
  for(const key of ['x1','y1','x2','y2'] as const)expect(Math.abs(a[2][key]-b[2][key]/2)).toBeLessThanOrEqual(2);
 });
 it('CF3 declines disconnected vertical ink',()=>expect(verticals(fixture('disconnected'))).toHaveLength(3));
 it('CF4 declines an internal stroke with only one horizontal join',()=>expect(verticals(fixture('one-end'))).toHaveLength(3));
 it('CF5 does not invent a divider in an unruled cell',()=>expect(verticals(fixture('no-extra'))).toHaveLength(3));
 it('GF1 retains existing axes and two independently measured short dividers',()=>{
  const a=verticals(fixture('merged')),b=verticals(fixture('two-axes'));
  expect(b).toHaveLength(5);for(const l of a)expect(b).toContainEqual(l);
 });
 it('GF2 preserves original raster bytes and thin printed rules',()=>{
  const input=fixture('merged',1,1),original=input.pixels.slice();
  expect(verticals(input)).toHaveLength(4);expect(input.pixels).toEqual(original);
 });
});

describe('local short-frame endpoint and row pitch evidence',()=>{
 const band=(y:number,x=200,end=800)=>({horizontal:true,acrossStart:y,acrossEnd:y+1,alongStart:x,alongEnd:end});
 const fixture=()=>[band(400),band(420,201,799),band(440,200,801),band(460,201,800),band(480),band(500,199,799),band(520)];
 it('CF1 clusters antialiased endpoint differences without dropping a row',()=>expect(groupLocalRuleFrames(fixture(),1000,180)[0].bands).toHaveLength(7));
 it('CF2 preserves the frame across a doubled sampling scale',()=>{
  const doubled=fixture().map(b=>({...b,acrossStart:b.acrossStart*2,acrossEnd:b.acrossEnd*2,alongStart:b.alongStart*2,alongEnd:b.alongEnd*2}));
  expect(groupLocalRuleFrames(doubled,2000,360)[0].bands).toHaveLength(7);
 });
 it('CF3 excludes unrelated horizontal strokes',()=>expect(groupLocalRuleFrames([...fixture(),band(200,100,950)],1000,180)).toHaveLength(1));
 it('CF4 separates stacked independent frames within the page-relative length',()=>{
  const b=fixture();expect(groupLocalRuleFrames([...b,...b.map(v=>({...v,acrossStart:v.acrossStart+180,acrossEnd:v.acrossEnd+180}))],1000,180)).toHaveLength(2);
 });
 it('CF5 does not merge incompatible lateral extents',()=>{const b=fixture();expect(groupLocalRuleFrames([...b,...b.map(v=>({...v,alongEnd:v.alongEnd+15}))],1000,180)).toHaveLength(2);});
 it('GF1 two strokes alone cannot establish a local frame',()=>expect(groupLocalRuleFrames(fixture().slice(0,2),1000,180)).toHaveLength(0));
 it('GF2 preserves input and deterministic grouping',()=>{const b=fixture(),before=JSON.stringify(b);expect(groupLocalRuleFrames([...b].reverse(),1000,180)).toEqual(groupLocalRuleFrames(b,1000,180));expect(JSON.stringify(b)).toBe(before);});
 it('recovers a real pixel grid with one-pixel horizontal endpoint variations',()=>{
  const width=1000,height=1500,pixels=new Uint8Array(width*height).fill(255);
  for(const [i,y] of [400,420,440,460,480,500,520].entries()){
   for(let row=y;row<y+2;row++)pixels.fill(0,row*width+200-(i%2),row*width+802+(i%3));
  }
  for(const x of [200,350,500,650,800])for(let y=x===200||x===800?400:420;y<=521;y++)pixels.fill(0,y*width+x,y*width+x+2);
  const parts=partitionRuledComponents(findStraightRuleLines({width,height,pixels}),1.6).filter(c=>{const {x,y}=straightRuleAxes(c.lines,1.6);return isBoundedStraightRuleGrid(c.lines,1.6)&&hasStraightRuleEvidence(c.lines,x,y,c.region,1.6);});
  expect(parts).toHaveLength(1);
  const axes=straightRuleAxes(parts[0].lines,1.6);expect(axes.x).toHaveLength(5);expect(axes.y).toHaveLength(7);
 });
});
