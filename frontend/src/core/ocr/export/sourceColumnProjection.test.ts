import {describe,it,expect} from 'vitest';
import type {OcrPageResult,OcrBlock} from '../types';
import {projectSourceColumns} from './sourceColumnProjection';
function page(i:number):OcrPageResult {
 const block=(id:string,x:number,y:number,width:number,height:number,text:string):OcrBlock=>({id,type:'paragraph',text,source:'native-pdf',rect:{x,y:842-y-height,width,height}});
 return {pageNumber:i+1,pageIndex:i,status:'success',width:595,height:842,geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,842],blocks:[
  block('h',48,25,253,9,'Measured running header'),
  ...[100,135,170].map((y,j)=>block('l'+j,48,y,236,20,'Left prose '+j)),
  ...[100,135,170].map((y,j)=>block('r'+j,308,y,237,20,'Right prose '+j)),
  block('f',156,803,284,11,'Measured footer | PAGE '+(i+1)),
 ]};
}
describe('measured native column projection',()=>{
 it('assigns both witnessed body lanes once and derives margins',()=>{
  const p=[page(0),page(1)],plan=projectSourceColumns(p);
  expect(plan.size).toBe(2);
  for(const v of plan.values()){
   expect([...v.columns.values()]).toEqual([0,0,0,1,1,1]);
   expect(v.setup.sourceDocxColumns).toEqual({left:48,right:308,width:237,gap:23});
   expect(v.ids).toEqual(new Set(['h','f']));
  }
 });
 it('retains per-page literal footer readings',()=>{
  const p=[page(0),page(1)],plan=projectSourceColumns(p);
  expect(plan.get(p[1])?.setup.runningFooter).toBe('Measured footer | PAGE 2');
  expect(plan.get(p[1])?.setup.footerPageNumbers).toBe(false);
 });
 it('leaves a real spanning body object to ordinary editable layout',()=>{
  const p=[page(0),page(1)];
  p[1].blocks.push({id:'cross',type:'paragraph',rect:{x:48,y:680,width:480,height:20},text:'Spanning body'});
  expect(projectSourceColumns(p).size).toBe(0);
 });
 it('does not treat inconsistent page furniture as repeated',()=>{
  const p=[page(0),page(1)];p[1].blocks[0].text='Different heading';
  expect(projectSourceColumns(p).size).toBe(0);
 });
 it('does not project a stale page number or missing transform',()=>{
  const p=[page(0),page(1)];p[1].pageIndex=3;
  expect(projectSourceColumns(p).size).toBe(0);
  p[1]=page(1);delete p[1].viewportTransform;
  expect(projectSourceColumns(p).size).toBe(0);
 });
 it('does not mutate source identities, text or rectangles',()=>{
  const p=[page(0),page(1)],original=JSON.stringify(p);projectSourceColumns(p);
  expect(JSON.stringify(p)).toBe(original);
 });
 it('leaves single-column and single-page sources unchanged',()=>{
  const p=[page(0),page(1)];p.forEach(v=>v.blocks=v.blocks.filter(b=>!b.id.startsWith('r')));
  expect(projectSourceColumns(p).size).toBe(0);
  expect(projectSourceColumns([page(0)]).size).toBe(0);
 });
});
