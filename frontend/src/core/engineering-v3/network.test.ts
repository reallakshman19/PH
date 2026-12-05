import {describe,it,expect} from 'vitest';
import type {CadHarvestedPath,Point2D} from '../cad-geometry/types';
import {profileForRegion,type AcquiredRegion,type Route} from './contracts';
import {reconstructRegion} from './reconstruct';
import {buildRouteGraph} from './routeGraph';
import {splitUniqueBranches,consolidateStraightRoutes} from './network';
const p=(x:number,y:number):Point2D=>({x,y});
const route=(id:string,a:Point2D,b:Point2D):Route=>({id,kind:'thick-stroke',graphicalWidthPt:2.16,sourceIds:[id],curve:{kind:'line',line:{a,b}}});
const line=(id:string,a:Point2D,b:Point2D,width:number):CadHarvestedPath=>({id,strokeWidth:width,paintingOp:'stroke',subpaths:[{points:[a,b],isClosed:false,operations:[{type:'move',point:a},{type:'line',point:b}]}]});
function scene(paths:CadHarvestedPath[]):AcquiredRegion{
 return {input:{documentId:'doc',revision:'r',region:{id:'r',name:'r',pageNumber:1,view:'isometric',scale:'nts',lines:'unknown',rect:{x:0,y:0,width:200,height:200}}},paths,text:[],ocr:[],raster:[],notes:[]};
}
describe('network-aware engineering reconstruction',()=>{
 it('uses the connected heavy ISO network and keeps all thin native paths',()=>{
  const heavy=[line('a',p(10,20),p(50,20),2.16),line('b',p(50,20),p(80,20),2.16),line('c',p(80,20),p(80,90),2.16)];
  const thin=Array.from({length:8},(_,i)=>line('d'+i,p(10,100+i*3),p(160,100+i*3),.31));
  const s=scene([...heavy,...thin]),profile=profileForRegion(s.input.region),r=reconstructRegion(s,profile);
  expect(r.routes).toHaveLength(2);expect(r.routes.flatMap(r=>r.sourceIds)).toHaveLength(3);
  expect(thin.every(t=>r.remainingPathIds.includes(t.id))).toBe(true);
  expect(reconstructRegion(s,{...profile,strokeFocus:'all'}).routes.length).toBeGreaterThan(2);
 });
 it('allows multiple connected chains separated by fitting gaps and sparse intermediate strokes',()=>{
  const heavy=Array.from({length:3},(_,j)=>Array.from({length:3},(_,i)=>line('p'+j+i,p(10+i*10,20+j*20),p(20+i*10,20+j*20),2.16))).flat();
  const thin=Array.from({length:30},(_,i)=>line('d'+i,p(100,10+i*3),p(150,10+i*3),.31));
  const s=scene([...heavy,...thin,line('medium',p(100,120),p(150,120),1)]);
  const r=reconstructRegion(s,profileForRegion(s.input.region));expect(r.routes).toHaveLength(3);expect(r.remainingPathIds).toContain('medium');
 });
 it('consolidates uninterrupted lines but preserves a three-port junction',()=>{
  const a=route('a',p(0,0),p(10,0)),b=route('b',p(10,0),p(20,0)),c=route('c',p(10,0),p(10,10));
  expect(consolidateStraightRoutes([a,b],.35)).toHaveLength(1);
  expect(consolidateStraightRoutes([a,b,c],.35)).toHaveLength(3);
 });
 it('splits an unambiguous terminal tee without joining an interior crossing',()=>{
  const r=[route('h',p(0,10),p(40,10)),route('b',p(10,0),p(10,10)),route('cross',p(25,0),p(25,20))];
  const out=splitUniqueBranches(r,.35);
  expect(out).toHaveLength(4);expect(buildRouteGraph(out).nodes.filter(n=>n.ports.length===3)).toHaveLength(1);
 });
 it('does not split competing headers at an ambiguous terminal',()=>{
  const r=[route('h',p(0,10),p(40,10)),route('h2',p(0,10.2),p(40,10.2)),route('b',p(10,0),p(10,10))];
  expect(splitUniqueBranches(r,.35)).toEqual(r);
 });
 it('F5a: clusters connected heavy pipes even when thin drafting clutter is sparser than 1.15x heavy count',()=>{
  const heavy=[line('h1',p(10,20),p(30,20),2.2),line('h2',p(30,20),p(60,20),2.2),line('h3',p(60,20),p(60,50),2.2),line('h4',p(60,50),p(90,50),2.2)];
  const thin=[line('t1',p(10,80),p(40,80),.35),line('t2',p(10,90),p(40,90),.35),line('t3',p(10,100),p(40,100),.35)];
  const s=scene([...heavy,...thin]),r=reconstructRegion(s,profileForRegion(s.input.region));
  expect(r.routes.every(rt=>rt.kind==='thick-stroke')).toBe(true);
  expect(thin.every(t=>r.remainingPathIds.includes(t.id))).toBe(true);
 });
});
