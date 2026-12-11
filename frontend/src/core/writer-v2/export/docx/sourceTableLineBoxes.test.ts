import {describe,it,expect} from 'vitest';
import {fitSourceTableLineBoxes} from './sourceTableLineBoxes';
import type {PortableTableBlock,PortableParagraphBlock} from './types';
type Cell=PortableTableBlock['rows'][number]['cells'][number];
const cell=(text:string,fontFamily:string|undefined='Arial'):Cell=>({width:60,style:{padding:2},children:[{type:'paragraph',children:[{text,style:{fontFamily,fontSize:10}}]}]});
describe('measured source cell line boxes',()=>{
 it('CF: measured blank cells remove invented padding without a tiny fixed text line',()=>{
  const input=cell('');const out=fitSourceTableLineBoxes(input,17.2);
  expect(out.style?.padding).toBe(0);expect(out.children).toEqual(input.children);
  expect((out.children[0] as PortableParagraphBlock).typography?.linePoints).toBeUndefined();
 });
 it('GF: deliberate whitespace and verified equations do not become blank placeholders',()=>{
  const blank=cell('');const equation:Cell={...blank,children:[{type:'paragraph',equationText:'x²',children:[]}]};
  expect(fitSourceTableLineBoxes(equation,17.2)).toBe(equation);
  expect(fitSourceTableLineBoxes({...blank,rowSpan:2},17.2).style?.padding).toBe(2);
  expect(fitSourceTableLineBoxes(cell('\n'),17.2).style?.padding).toBe(2);
 });
 it('CF2: measured text retains exact text and font; padding fits physical row without fixing row height',()=>{
  const input=cell('-012.50'),output=fitSourceTableLineBoxes(input,12.5);
  expect(output.style?.padding).toBeCloseTo(.5);
  const p=output.children[0] as PortableParagraphBlock;
  expect(p.typography?.linePoints).toBeCloseTo(11.5);expect(p.children).toEqual((input.children[0] as PortableParagraphBlock).children);
 });
 it('CF3: a multiline cell that cannot fit keeps growing naturally; merged cells unchanged',()=>{
  const input=cell('first\nsecond');
  expect(fitSourceTableLineBoxes(input,14)).toBe(input);
  const merged={...cell('value'),rowSpan:2};expect(fitSourceTableLineBoxes(merged,20)).toBe(merged);
 });
 it('CF4: equation and tabular text retain independent layout',()=>{
  const input=cell('x²');
  const equation:Cell={...input,children:[{type:'paragraph',equationText:'x²',children:[{text:'x²',style:{fontFamily:'Arial',fontSize:10}}]}]};
  expect(fitSourceTableLineBoxes(equation,20)).toBe(equation);
  const tab=cell('Pressure\t12.5');expect(fitSourceTableLineBoxes(tab,20)).toBe(tab);
 });
 it('GF: unverified font identity is not squeezed into a measured box',()=>{
  const input=cell('unverified','');expect(fitSourceTableLineBoxes({...input,children:[{type:'paragraph',children:[{text:'unverified',style:{fontSize:10}}]}]},14).children[0]).not.toHaveProperty('typography');
 });
});
