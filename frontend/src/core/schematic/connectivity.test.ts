import { describe, expect, it } from 'vitest';
import { addSchematicLink, addSchematicNode, EMPTY_SCHEMATIC, schematicGroups, type SchematicGraph } from './connectivity';

const area = { x: 0, y: 0, width: 100, height: 100 };
const abcd = () => {
  let g: SchematicGraph = EMPTY_SCHEMATIC;
  for (const [id,x,y] of [['a',10,50],['b',90,50],['c',50,10],['d',50,90]] as const) {
    g = addSchematicNode(g, { id, label: id === 'a' || id === 'c' ? 'Same off-page tag' : id, kind: id === 'a' || id === 'c' ? 'off-page' : 'junction', point: {x,y} }, area);
  }
  return g;
};
describe('schematic graph', () => {
  it('keeps crossing process links and equal off-page labels independent', () => {
    const g = addSchematicLink(addSchematicLink(abcd(), { id:'1', kind:'process', from:'a', to:'b', waypoints:[] }, area),
      { id:'2', kind:'process', from:'c', to:'d', waypoints:[{ x:50, y:50 }] }, area);
    expect(schematicGroups(g, 'process')).toEqual([['a','b'],['c','d']]);
    expect(g.nodes.filter(n => n.kind === 'off-page')).toHaveLength(2);
  });
  it('keeps signal connectivity separate even at a shared symbol', () => {
    const g = addSchematicLink(addSchematicLink(abcd(), { id:'1', kind:'process', from:'a', to:'b', waypoints:[] }, area),
      { id:'2', kind:'signal', from:'b', to:'c', waypoints:[] }, area);
    expect(schematicGroups(g, 'process')).toEqual([['a','b']]);
    expect(schematicGroups(g, 'signal')).toEqual([['b','c']]);
  });
  it('joins process legs only through an explicitly shared node', () => {
    const g = addSchematicLink(addSchematicLink(abcd(), { id:'1', kind:'process', from:'a', to:'b', waypoints:[] }, area),
      { id:'2', kind:'process', from:'b', to:'c', waypoints:[{x:63,y:36}] }, area);
    expect(schematicGroups(g, 'process')).toEqual([['a','b','c']]);
  });
  it('does not join two contacts through a common equipment symbol', () => {
    const input = addSchematicNode(abcd(), {id:'panel',kind:'equipment',label:'Logic panel',point:{x:50,y:50}}, area);
    const g = addSchematicLink(addSchematicLink(input, {id:'1',kind:'signal',from:'a',to:'panel',waypoints:[]},area),
      {id:'2',kind:'signal',from:'c',to:'panel',waypoints:[]},area);
    expect(schematicGroups(g,'signal')).toEqual([['a','panel'],['c','panel']]);
  });
  it('rejects unknown endpoints, duplicate links, and off-region evidence', () => {
    const g = abcd();
    const edge = { id:'1', kind:'process', from:'a', to:'b', waypoints:[] } as const;
    expect(() => addSchematicLink(g, { ...edge, waypoints: [], to:'x' }, area)).toThrow('confirmed symbols');
    expect(() => addSchematicLink(g, { ...edge, waypoints: [{x:120,y:20}] }, area)).toThrow('inside');
    expect(() => addSchematicLink(addSchematicLink(g, {...edge, waypoints: []}, area),
      { ...edge, id:'2', from:'b', to:'a', waypoints: [] }, area)).toThrow('already have');
  });
});
