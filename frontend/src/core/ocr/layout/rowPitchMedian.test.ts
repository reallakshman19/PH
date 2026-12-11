import {describe,it,expect} from 'vitest';
import {RowPitchMedian} from './rowPitchMedian';
describe('exact streaming pitch median',()=>{
 it('matches the independent sorted oracle at every prefix of 1000 varying physical pitches',()=>{
  const values=Array.from({length:1000},(_,i)=>5+(i*37%107)/10),stream=new RowPitchMedian(),seen:number[]=[];
  for(const v of values){stream.add(v);seen.push(v);const sorted=seen.slice().sort((a,b)=>a-b);expect(stream.value).toBe(sorted[Math.floor(sorted.length/2)]);}
 });
 it('retains exact upper median for even duplicates and reverse order',()=>{
  const stream=new RowPitchMedian();for(const v of [20,20,10,10])stream.add(v);expect(stream.size).toBe(4);expect(stream.value).toBe(20);
 });
});
