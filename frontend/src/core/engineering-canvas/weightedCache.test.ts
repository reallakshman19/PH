import {describe,it,expect} from 'vitest';
import {WeightedCache} from './weightedCache';

describe('bounded render resource cache',()=>{
  it('keeps frequently used entries and respects estimated geometry cost',()=>{
    const cache=new WeightedCache<string,object>(3,10);
    const a={},b={},c={};
    cache.set('a',a,4);cache.set('b',b,3);cache.set('c',c,3);
    expect(cache.get('a')).toBe(a);
    cache.set('d',{},4);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('c')).toBeUndefined();
    expect(cache.get('a')).toBe(a);
    expect(cache.weight).toBe(8);
    cache.set('a',{},2);
    expect(cache.weight).toBe(6);
    cache.set('huge',{},11);
    expect(cache.get('huge')).toBeUndefined();
    expect(cache.weight).toBe(6);
  });
  it('limits entries independently of weight',()=>{
    const cache=new WeightedCache<number,number>(2,100);
    cache.set(1,1,1);cache.set(2,2,1);cache.set(3,3,1);
    expect(cache.size).toBe(2);expect(cache.get(1)).toBeUndefined();
    expect(cache.get(2)).toBe(2);
  });
});
