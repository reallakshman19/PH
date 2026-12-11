import {describe,it,expect} from 'vitest';
import {compareOcrLineReadings,type AlternateOcrLine} from './compareOcrLineReadings';
import type {OcrPageResult,OcrLine} from '../types';
const alt=(id:string,text:string,x:number,y:number,width=100):AlternateOcrLine=>({id,text,bbox:{x,y,width,height:12}});
const line=(id:string,text:string,x:number,y:number,width=100):OcrLine=>({...alt(id,text,x,y,width),pageIndex:0,confidence:.94,wordIds:[]});
const page=(lines:OcrLine[]):OcrPageResult=>({pageIndex:0,pageNumber:1,status:'success',pageType:'mixed',geometryProvenance:'pdf-user-space-v2',lines,blocks:[]});
describe('geometry-owned OCR comparison',()=>{
 it('CF1: preserves mathematical differences without editing either reading',()=>{
  const p=page([line('a','m/s?',20,100),line('b','012.50',20,80),line('c','GM/r2',20,60)]);
  const b=[alt('x','m/s²',21,100),alt('y','012.50',20,80),alt('z','GM/r²',20,60)];
  const snapshot=JSON.stringify([p,b]);const out=compareOcrLineReadings(p,0,b)!;
  expect(out.pairs.map(x=>x.agrees)).toEqual([false,true,false]);expect(JSON.stringify([p,b])).toBe(snapshot);
 });
 it('CF2: same text in another column or row cannot acquire the wrong owner',()=>{
  const p=page([line('a','PS-0017',20,100),line('b','PS-0017',220,100)]);
  const out=compareOcrLineReadings(p,0,[alt('x','PS-0017',220,100),alt('y','PS-0017',20,200)])!;
  expect(out.pairs.map(x=>x.primary.id)).toEqual(['b']);expect(out.unmatchedPrimary).toBe(1);expect(out.unmatchedAlternate).toBe(1);
 });
 it('CF3: split/duplicate line evidence remains unmatched rather than choosing by confidence',()=>{
  const p=page([line('a','a whole line',20,100)]);
  const out=compareOcrLineReadings(p,0,[alt('x','part 1',20,100,70),alt('y','part 2',50,100,70)])!;
  expect(out.pairs).toHaveLength(0);expect(out.unmatchedAlternate).toBe(2);
 });
 it('GF1: measured area excludes crossing and native lines',()=>{
  const p=page([line('a','inside',20,100),{...line('n','native',20,80),source:'native-pdf'},line('o','outside',20,200)]);
  const out=compareOcrLineReadings(p,0,[alt('x','inside',20,100),alt('y','native',20,80),alt('z','outside',20,200)],{x:0,y:50,width:150,height:100})!;
  expect(out.pairs).toHaveLength(1);expect(out.unmatchedPrimary).toBe(0);expect(out.unmatchedAlternate).toBe(1);
 });
 it('CF4: measured detector margin may be taller than ink while a merged detection remains ambiguous',()=>{
  const p=page([line('a','m/s?',20,100),line('b','GM/r?',20,140)]);
  const padded={...alt('x','m/s²',18,90,106),bbox:{x:18,y:90,width:106,height:32}};
  const overTall={...alt('z','merged',18,90,106),bbox:{x:18,y:90,width:106,height:74}};
  const out=compareOcrLineReadings(p,0,[padded,overTall])!;
  expect(out.pairs.map(x=>x.primary.id)).toEqual(['a']);
  expect(out.pairs[0].alternate.text).toBe('m/s²');
  expect(out.unmatchedAlternate).toBe(1);
 });
 it('CF5: padded line comparison is invariant under quarter-turns',()=>{
  const a={...line('a','+12.50',20,20),bbox:{x:20,y:20,width:100,height:10}};
  const b={...alt('b','−12.50',20,13),bbox:{x:20,y:13,width:100,height:24}};
  const rotate=(r:AlternateOcrLine['bbox'])=>({x:200-r.y-r.height,y:r.x,width:r.height,height:r.width});
  let primary=a,alternate=b;
  for(let turn=0;turn<4;turn++){
   const result=compareOcrLineReadings(page([primary]),0,[alternate])!;
   expect(result.pairs).toHaveLength(1);expect(result.pairs[0].agrees).toBe(false);
   expect(result.pairs[0].primary.bbox).toEqual(primary.bbox);
   primary={...primary,bbox:rotate(primary.bbox)};alternate={...alternate,bbox:rotate(alternate.bbox)};
  }
 });
 it('GF2: foreign or unmeasured primary pages cannot produce spatial comparison',()=>{
  const p=page([line('a','same',20,100)]);const b=[alt('x','same',20,100)];
  expect(compareOcrLineReadings(p,1,b)).toBeUndefined();
  expect(compareOcrLineReadings({...p,geometryProvenance:undefined},0,b)).toBeUndefined();
 });
});

it('allows an explicit source-area review to compare native text without promoting the OCR alternative',()=>{
 const r={x:10,y:10,width:100,height:12};
 const primary={pageIndex:0,pageNumber:1,status:'success' as const,geometryProvenance:'pdf-user-space-v2' as const,blocks:[],
  lines:[{id:'native',pageIndex:0,text:'+12.50',bbox:r,source:'native-pdf' as const,wordIds:[],confidence:1}]};
 const alt=[{id:'raster',text:'−12.50',bbox:r}];
 expect(compareOcrLineReadings(primary,0,alt,r)?.pairs).toHaveLength(0);
 const review=compareOcrLineReadings(primary,0,alt,r,true);
 expect(review?.pairs[0]).toMatchObject({primary:{text:'+12.50'},alternate:{text:'−12.50'},agrees:false});
});
