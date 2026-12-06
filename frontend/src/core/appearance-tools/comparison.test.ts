import {describe,it,expect} from 'vitest';
import {equalAppearanceValue,matchesAppearanceFields} from './comparison';
import type {AppearanceSnapshot} from './contracts';
describe('shared appearance matching',()=>{
  const a:AppearanceSnapshot={type:'shape-rect',properties:{borderColor:'#ABC',borderWidth:2}};
  const b:AppearanceSnapshot={type:'line',properties:{borderColor:'#aabbcc',borderWidth:2}};
  it('matches equivalent paint colors without coercing numbers or ignoring missing selected criteria',()=>{
    expect(equalAppearanceValue('#ABC','#aabbcc')).toBe(true);
    expect(equalAppearanceValue(2,'2')).toBe(false);
    expect(matchesAppearanceFields(a,b,['borderColor','borderWidth'],false)).toBe(true);
    expect(matchesAppearanceFields(a,b,['borderColor','opacity'],false)).toBe(false);
    expect(matchesAppearanceFields(a,b,['borderColor'],true)).toBe(false);
  });
});
