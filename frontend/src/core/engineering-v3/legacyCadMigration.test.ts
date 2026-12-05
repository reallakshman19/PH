import {webcrypto} from 'node:crypto';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cadPathSha256,type CadPathEdit} from '../cad-geometry/cadProjectCodec';
import type {SourceScene,SourceScenePath} from '../cad-geometry/sourceScene';
import {draftNativePath,materializeNativePath} from '../engineering-canvas/nativePaths';
import {collectLegacyCadMigration} from './legacyCadMigration';

const DUMMY='sha256:'+'0'.repeat(64);
const pt=(x:number,y:number)=>({x,y});
const path=(id:number,x:number,y:number):SourceScenePath=>
 materializeNativePath(`cad-op-path-2-${id}`,{...draftNativePath('line',[pt(x,y),pt(x+20,y)]),strokeColor:'#1766a4'});
const scene=(paths:SourceScenePath[]):SourceScene=>({
 pageNumber:2,width:300,height:300,region:{x:0,y:0,width:100,height:100},
 paths,outside:0,imageOps:0,clipOps:0,layers:[],
});
const sourceEdit=async(p:SourceScenePath,patch:Partial<CadPathEdit>={}):Promise<CadPathEdit>=>({
 pageNumber:2,pathId:p.id,pathSha256:await cadPathSha256(p),x:12,y:0,hidden:false,...patch,
});
const authored=(suffix:string,x:number,y:number,patch:Partial<CadPathEdit>={}):CadPathEdit=>({
 pageNumber:2,pathId:`cad-local-path-2-${suffix.repeat(32)}`,pathSha256:DUMMY,
 native:{...draftNativePath('line',[pt(x,y),pt(x+20,y)]),strokeColor:'#7f228c',dashArray:[4,2],
  lineCap:'round',strokeAlpha:.75,layerName:'PROCESS'},
 nativeOrder:3,x:0,y:0,hidden:false,...patch,
});

beforeEach(()=>{vi.stubGlobal('crypto',webcrypto);});
afterEach(()=>vi.unstubAllGlobals());

describe('migrate PDF-backed legacy CAD edits to a contained V3 region',()=>{
 it('only admits a verified original PDF path and preserves its edit even when it moved outside the crop',async()=>{
  const inside=path(1,20,25),crossing=path(2,90,35),outside=path(3,150,40);
  const moved=await sourceEdit(inside,{x:110,hidden:true,transform:[0,1,-1,0,80,0]});
  const oldHash=await sourceEdit({...inside,strokeColor:'#000000'});
  const crossingEdit=await sourceEdit(crossing),outsideEdit=await sourceEdit(outside);
  // Deliberately include a partially contained path from a looser scene.
  const result=await collectLegacyCadMigration(scene([inside,crossing]),[moved,crossingEdit,outsideEdit],[]);
  expect(result.edits).toEqual([moved]);
  expect(result.edits[0]).not.toBe(moved);
  expect(result.edits[0].transform).not.toBe(moved.transform);
  expect(result.migrated).toEqual({sourcePaths:1,authored:0});
  expect(result.ignored.map(i=>i.reason)).toEqual(['no-contained-source-path','no-contained-source-path']);
  expect((await collectLegacyCadMigration(scene([inside]),[oldHash],[])).ignored).toEqual([
   {pathId:inside.id,reason:'source-hash-mismatch'},
  ]);
 });
 it('bounds authored paint after rotation/translation, preserves style and does not share mutable legacy values',async()=>{
  const transformed=authored('a',110,20,{x:50,y:-80,transform:[0,1,-1,0,0,0],hidden:true});
  const movedAway=authored('b',20,30,{x:110});
  const boundaryCrosses=authored('c',30,100);
  const otherPage=authored('d',20,30,{pageNumber:3,pathId:`cad-local-path-3-${'d'.repeat(32)}`});
  const result=await collectLegacyCadMigration(scene([]),[transformed,movedAway,boundaryCrosses,otherPage],[]);
  expect(result.edits).toEqual([transformed]);
  expect(result.edits[0].native).not.toBe(transformed.native);
  expect(result.edits[0].native?.dashArray).not.toBe(transformed.native?.dashArray);
  expect(result.migrated).toEqual({sourcePaths:0,authored:1});
  expect(result.ignored.map(i=>i.reason)).toEqual(['authored-outside-region','authored-outside-region','different-page']);
 });
 it('does not override existing V3 entities, conflict-resolve duplicate IDs, or modify either input',async()=>{
  const legacyDifferent=authored('e',10,10),duplicate=authored('f',26,24),valid=authored('1',32,21);
  const current={...legacyDifferent,x:25,hidden:true};
  const legacy=[legacyDifferent,duplicate,{...duplicate,x:2},valid],before=JSON.stringify({legacy,current});
  const result=await collectLegacyCadMigration(scene([]),legacy,[current]);
  expect(result.edits).toEqual([valid]);
  expect(result.ignored.map(i=>i.reason)).toEqual(['existing-v3-id','duplicate-legacy-id','duplicate-legacy-id']);
  expect(JSON.stringify({legacy,current})).toBe(before);
 });
 it('excludes duplicates in the source scene rather than matching a coincidental same ID',async()=>{
  const first=path(1,20,20),second=path(1,40,40);
  const edit=await sourceEdit(first);
  expect((await collectLegacyCadMigration(scene([first,second]),[edit],[])).ignored).toEqual([
   {pathId:first.id,reason:'no-contained-source-path'},
  ]);
 });
 it('rejects invalid transforms and honours cancellation without returning a partial migration',async()=>{
  const bad=authored('a',20,20,{transform:[1,0,0,1,Infinity,0]});
  const good=authored('b',20,20);
  expect((await collectLegacyCadMigration(scene([]),[bad,good],[])).ignored[0].reason).toBe('invalid-edit');
  const ctl=new AbortController();
  ctl.abort(Error('stale revision'));
  await expect(collectLegacyCadMigration(scene([]),[good],[],ctl.signal)).rejects.toThrow('stale revision');
 });
});
