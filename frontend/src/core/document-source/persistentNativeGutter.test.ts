import {describe,it,expect} from 'vitest';
import {persistentNativeGutter} from './persistentNativeGutter';

const run=(x:number,y:number,width=100)=>({box:{x,y,width,height:10},height:10,baseline:y});
const rows=[0,12,24].map(y=>[run(0,y),run(115,y)]);
describe('persistent source gutter',()=>{
 it('separates a repeatedly witnessed narrow column gap',()=>expect(persistentNativeGutter(rows)(rows[1][0],rows[1][1])).toBe(true));
 it('does not infer a column from two isolated observations',()=>expect(persistentNativeGutter(rows.slice(0,2))(rows[1][0],rows[1][1])).toBe(false));
 it('does not bridge a spanning broad text row',()=>{
  const interrupted=[rows[0],[run(0,6,215)],rows[1],rows[2]];
  expect(persistentNativeGutter(interrupted)(rows[1][0],rows[1][1])).toBe(false);
 });
 it('preserves input geometry',()=>{
  const original=JSON.stringify(rows);persistentNativeGutter(rows);expect(JSON.stringify(rows)).toBe(original);
 });
});
