import {describe,it,expect} from 'vitest';
import {parseMaterialRows,printedQuantity,compareSchedule,materialKind} from './materialSchedule';
import {coordinateCallouts,slopeCallouts} from './callouts';
describe('drawing material and coordinate association',()=>{
 it('reads variable material columns, preserving a printed stock length and item code',()=>{
  const s=parseMaterialRows('s','fabrication',[['PT NO','COMPONENT DESCRIPTION','SIZE (Inch)','ITEM CODE','QTY'],['1','PIPE Sch 40','2','A.001','1.8m'],['2','ELBOW 90 DEG LR','2','B.002','2']]);
  expect(s.rows).toHaveLength(2);expect(s.rows[0].code).toBe('A.001');expect(printedQuantity(s.rows[0].quantity)).toEqual({value:1800,unit:'mm'});expect(materialKind(s.rows[1].description)).toBe('elbow');
 });
 it('does not add physical components from a schedule or equate stock length with installed length',()=>{
  const s=parseMaterialRows('s','fabrication',[['ITEM NO','DESCRIPTION','QTY'],['1','PIPE','1.8m'],['2','ELBOW','2']]);
  const components=[{id:'p',kind:'pipe' as const,routeIds:['r'],nodeIds:[],attributes:{}}];
  const rows=compareSchedule([s],components,[{id:'p',kind:'pipe',routeIds:['r'],attributes:{},count:1,lengthMm:1600}],{p:s.rows[0].id});
  expect(rows[0].knownInstalledLengthMm).toBe(1600);expect(rows[0].countDifference).toBeUndefined();expect(rows[1].matchingCount).toBe(0);expect(rows[1].countDifference).toBe(-2);
 });
 it('groups explicitly labelled coordinate text without treating ordinary dimensions as coordinates',()=>{
  const texts=[{id:'e',text:'E 185000',center:{x:50,y:10}},{id:'n',text:'N 105281',center:{x:50,y:20}},{id:'z',text:'CL. EL +100812',center:{x:55,y:30}},{id:'d',text:'337',center:{x:50,y:40}},{id:'s',text:'SLOPE 1:200',center:{x:50,y:50}}];
  expect(coordinateCallouts(texts)).toMatchObject([{coordinates:{x:185000,y:105281,z:100812}}]);expect(slopeCallouts(texts)[0].ratio).toBe(.005);
 });
 it('IR-208: retains itemless schedule rows and reconciles gasket/bolt/instrument/other components',()=>{
  const s=parseMaterialRows('s','bom',[['ITEM NO','DESCRIPTION','QTY'],['','SPIRAL WOUND GASKET','4'],['','STUD BOLT M16','8']]);
  expect(s.rows).toHaveLength(2);
  expect(s.rows[0].item).toBe('');
  const comps=[{id:'g1',kind:'gasket' as const,routeIds:['r1'],nodeIds:[],attributes:{}},{id:'b1',kind:'bolt' as const,routeIds:['r2'],nodeIds:[],attributes:{}}];
  const compared=compareSchedule([s],comps,[{id:'g1',kind:'gasket',routeIds:['r1'],attributes:{},count:1},{id:'b1',kind:'bolt',routeIds:['r2'],attributes:{},count:1}],{g1:s.rows[0].id,b1:s.rows[1].id});
  expect(compared[0].matchingCount).toBe(1);
  expect(compared[1].matchingCount).toBe(1);
 });
});
