import {describe,it,expect} from 'vitest';
import type {OcrWord} from '../types';
import {recoverPairedRowTables} from './pairedRowStructure';
import {detectOcrTables} from '../tables/ocrTableDetector';
import {structureRecognizedOcrPage} from './ocrRecognizedStructure';

const labels=['A/G','APS','B/G','CA','CS','OD','PL','SP'];
const definitions=['ABOVE GROUND','CENTRAL PUMP STATION','BELOW GROUND','CORROSION ALLOWANCE','CARBON STEEL','OUTSIDE DIAMETER','PIPELINE','STANDARD SPECIFICATION'];
const widths=[77.8,137,79.4,121.8,74.2,93.5,42.8,101.8];
const ys=[89.2,106.3,123.4,140.6,156.8,173,190.2,207.7];
const word=(id:string,text:string,x:number,y:number,width:number):OcrWord=>({id,pageIndex:3,text,normalizedText:text,confidence:.97,bbox:{x,y,width,height:9.4}});
const fixture=()=>labels.flatMap((s,i)=>[word('k'+i,s,179-s.length*2.8,ys[i],s.length*5.6),word('v'+i,definitions[i],361-widths[i]/2,ys[i],widths[i])]);
const expected=labels.map((label,i)=>[label,definitions[i]]);
const matrix=(t:ReturnType<typeof recoverPairedRowTables>[number])=>t.rows.map(r=>r.cells.map(c=>c.text));
describe('shared paired-row source intelligence',()=>{
 it('CF1: captionless centered, text-only table retains all eight associations and original owners',()=>{
  const w=fixture().map(x=>({...x,source:'native-pdf' as const}));
  const t=recoverPairedRowTables({words:w,pageIndex:3,coordinateOrigin:'top-left'});
  expect(t).toHaveLength(1);expect(matrix(t[0])).toEqual(expected);
  expect(t[0].wordIds).toHaveLength(16);expect(new Set(t[0].wordIds).size).toBe(16);
  expect(t[0].rows.flatMap(r=>r.cells.flatMap(c=>c.sourceRunIds??[]))).toHaveLength(16);
 });
 it('CF2: independent prose columns must not become paired tables',()=>{
  const w=ys.flatMap((y,i)=>[word('l'+i,i===0?'The independent column continues here':'with independent narrative lines '+i,30,y,180),word('r'+i,i===0?'Another independent paragraph begins here':'and continues its separate discussion '+i,290,y,180)]);
  expect(recoverPairedRowTables({words:w,pageIndex:3,coordinateOrigin:'top-left'})).toEqual([]);
  expect(detectOcrTables({words:w,pageIndex:3,pageWidth:612,pageHeight:792,coordinateOrigin:'top-left'})).toEqual([]);
 });
 it('CF3: native coordinate projection preserves row order and geometry',()=>{
  const w=fixture().map(x=>({...x,bbox:{...x.bbox,y:792-x.bbox.y-x.bbox.height}}));
  const t=recoverPairedRowTables({words:w,pageIndex:3,viewportTransform:[1,0,0,-1,0,792]});
  expect(t).toHaveLength(1);expect(matrix(t[0])).toEqual(expected);
  expect(t[0].rows[0].cells[0].bbox.y).toBeGreaterThan(t[0].rows[7].cells[0].bbox.y);
 });
 it('GF1: header/footer are excluded and raster tokens are grouped through shared detector',()=>{
  const w=[word('heading','ABBREVIATIONS',290,60,86),...fixture().flatMap(v=>v.id.startsWith('v')&&v.text.includes(' ')?v.text.split(' ').map((s,i,a)=>word(v.id+'-'+i,s,v.bbox.x+i*v.bbox.width/a.length,v.bbox.y,v.bbox.width/a.length-2)):[v]),word('footer','Document reference',93,750,181),word('page','Page 4 of 16',486,750,51)];
  const t=detectOcrTables({words:w,pageWidth:612,pageHeight:792,pageIndex:3,coordinateOrigin:'top-left'});
  const paired=t.filter(x=>x.id.startsWith('paired-rows-'));expect(paired).toHaveLength(1);expect(matrix(paired[0])).toEqual(expected);
  expect(paired[0].wordIds).not.toContain('heading');expect(paired[0].wordIds).not.toContain('footer');
  expect(t.flatMap(x=>x.wordIds??[]).length).toBe(new Set(t.flatMap(x=>x.wordIds??[])).size);
 });
 it('CF4: explicit separator lane establishes two repeated-key signed-value rows',()=>{
  const w=[word('k1','PS',20,100,12),word('d1',':',50,100,4),word('v1','+12.50',100,100,40),
   word('k2','PS',20,117,12),word('d2',':',50,117,4),word('v2','-12.50',100,117,40)];
  const tables=recoverPairedRowTables({words:w,pageIndex:3,coordinateOrigin:'top-left'});
  expect(tables).toHaveLength(1);expect(matrix(tables[0])).toEqual([['PS :','+12.50'],['PS :','-12.50']]);
  expect(new Set(tables[0].wordIds).size).toBe(6);
  expect(recoverPairedRowTables({words:w.filter(x=>!x.id.startsWith('d')),pageIndex:3,coordinateOrigin:'top-left'})).toEqual([]);
  expect(recoverPairedRowTables({words:w,pageIndex:3,coordinateOrigin:'top-left',minRows:3})).toEqual([]);
 });
 it('CF5: a corroborated wrapped value extends its own cell and not the next key',()=>{
  const w=[word('k1','CA',20,100,12),word('d1',':',50,100,4),word('v1','CORROSION',100,100,60),
   word('continuation','ALLOWANCE',100,112,65),word('k2','OD',20,132,12),word('d2',':',50,132,4),
   word('v2','OUTSIDE DIAMETER',100,132,110)].map(x=>({...x,source:'native-pdf' as const}));
  const t=recoverPairedRowTables({words:w,pageIndex:3,coordinateOrigin:'top-left'});
  expect(t).toHaveLength(1);expect(matrix(t[0])).toEqual([['CA :','CORROSION ALLOWANCE'],['OD :','OUTSIDE DIAMETER']]);
  expect(t[0].rows[0].cells[1].sourceRunIds).toEqual(['v1','continuation']);
  expect(t[0].rows[0].cells[1].bbox.y+t[0].rows[0].cells[1].bbox.height).toBeLessThan(t[0].rows[1].cells[1].bbox.y+1e-8);
  const unrelated=w.map(x=>x.id==='continuation'?{...x,bbox:{...x.bbox,x:250}}:x);
  expect(recoverPairedRowTables({words:unrelated,pageIndex:3,coordinateOrigin:'top-left'})).toEqual([]);
 });
 it('CF6: multiple wrapped definition lines remain owned atomically',()=>{
  const w=[word('k1','CA',20,100,12),word('d1',':',50,100,4),word('v1','CORROSION',100,100,60),
   word('v1b','DESIGN',100,112,40),word('v1c','ALLOWANCE',100,124,65),
   word('k2','OD',20,144,12),word('d2',':',50,144,4),word('v2','OUTSIDE DIAMETER',100,144,110)]
   .map(x=>({...x,source:'native-pdf' as const}));
  const tables=recoverPairedRowTables({words:w,pageIndex:3,coordinateOrigin:'top-left'});
  expect(tables).toHaveLength(1);
  expect(matrix(tables[0])).toEqual([['CA :','CORROSION DESIGN ALLOWANCE'],['OD :','OUTSIDE DIAMETER']]);
  expect(tables[0].rows[0].cells[1].sourceRunIds).toEqual(['v1','v1b','v1c']);
  const invalid=w.map(x=>x.id==='v1c'?{...x,bbox:{...x.bbox,x:250}}:x);
  expect(recoverPairedRowTables({words:invalid,pageIndex:3,coordinateOrigin:'top-left'})).toEqual([]);
 });
 it('GF2: partially consumed prose retains only its remaining evidence and measured bounds',()=>{
  const w=[...fixture(),word('heading','ABBREVIATIONS',290,60,86)];
  const blocks=structureRecognizedOcrPage({pageIndex:3,width:612,height:792,words:w,lines:[],detectTables:true,coordinateOrigin:'top-left',
   blocks:[{id:'prose',type:'paragraph',rect:{x:100,y:60,width:330,height:170},text:w.map(x=>x.text).join(' '),wordIds:w.map(x=>x.id)}]});
  const prose=blocks.find(x=>x.id==='prose');expect(prose?.wordIds).toEqual(['heading']);expect(prose?.rect).toEqual(w.at(-1)?.bbox);expect(prose?.text).toBe('ABBREVIATIONS');
 });
});

it('keeps a long unmatched physical band separate from two explicit schedules and ignores foreign-page words',()=>{
 const pair=(id:string,y:number)=>[word(id+'k','PS',20,y,12),word(id+'d',':',50,y,4),word(id+'v','12.50',100,y,40)];
 const words=[...pair('a',20),...pair('b',37),
  ...Array.from({length:2000},(_,i)=>word('note'+i,'Unrelated text',250,80+i*12,95)),
  ...pair('c',24100),...pair('d',24117),{...word('foreign','WRONG',20,20,35),pageIndex:4}];
 const tables=recoverPairedRowTables({words,pageIndex:3,coordinateOrigin:'top-left'});
 expect(tables).toHaveLength(2);
 expect(tables.flatMap(t=>t.wordIds)).toEqual(['ak','ad','av','bk','bd','bv','ck','cd','cv','dk','dd','dv']);
});
