import {describe,it,expect} from 'vitest';
import {profileForRegion,type AcquiredRegion,type RegionResult,type Route} from './contracts';
import {createEditSession,dispatchEngineering,editableRoutes,undoEngineering,redoEngineering,editedModel} from './editing';
import {projectUnifiedCad} from './unifiedCad';
import {draftNativePath} from '../engineering-canvas/nativePaths';
import {joinNativePolylines,filletNativeLines} from '../engineering-canvas/pathConstruction';
import {decodeArchive,encodeArchive,makeArchive,regionStorageKey} from './projectArchive';
import type {CadPathEdit} from '../cad-geometry/cadProjectCodec';
const p=(x:number,y:number)=>({x,y});
const line=(id:string,x:number,y:number,x2:number,y2:number):Route=>({id,kind:'centerline',sourceIds:[id],curve:{kind:'line',line:{a:p(x,y),b:p(x2,y2)}}});
function result(routes:Route[]):RegionResult{
 const acquired:AcquiredRegion={input:{documentId:'doc',revision:'doc',region:{id:'r',name:'r',pageNumber:1,view:'plan',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
 return {acquired,routes,profile:profileForRegion(acquired.input.region),remainingPathIds:[],notes:[]};
}
describe('One V3 CAD and engineering document',()=>{
 it('moves a route with a native CAD command, updates connected routes and uses shared undo',()=>{
   const initial=createEditSession(result([line('a',0,0,20,0),line('b',20,0,20,20)]));
   const a=projectUnifiedCad(initial.present).edits.find(e=>e.pathId==='a')!;
   const moved=dispatchEngineering(initial,{type:'native-transaction',commands:[{id:'a',before:a,after:{...a,y:5}}]});
   expect(editableRoutes(moved.present)[0].curve).toEqual(line('a',0,5,20,5).curve);
   expect(editableRoutes(moved.present)[1].curve).toEqual(line('b',20,5,20,20).curve);
   const next=dispatchEngineering(moved,{type:'length',routeId:'a',lengthMm:3000});
   expect(undoEngineering(next).present).toBe(moved.present);
   expect(undoEngineering(undoEngineering(next)).present).toBe(initial.present);
   expect(redoEngineering(undoEngineering(next)).present).toBe(next.present);
 });
 it('keeps native rectangles as real compound CAD entities, not pipes',()=>{
   const initial=createEditSession(result([line('a',0,0,20,0)]));
   const native=draftNativePath('rectangle',[p(30,30),p(60,60)]);
   const edit:CadPathEdit={pathId:'cad-local-path-1-12345678901234567890123456789012',pageNumber:1,pathSha256:'sha256:'+'0'.repeat(64),x:0,y:0,hidden:false,native,nativeOrder:0};
   const next=dispatchEngineering(initial,{type:'native-transaction',commands:[{id:edit.pathId,after:edit}]});
   expect(projectUnifiedCad(next.present).edits).toHaveLength(2);
   expect(editedModel(next.present).result.routes).toHaveLength(1);
   const archive=makeArchive('doc',new Map([[regionStorageKey(next.present.base),next]]));
   const restored=decodeArchive(encodeArchive(archive)).archive.regions[0].document;
   expect(restored.cadEdits?.[edit.pathId].native?.subpaths[0].isClosed).toBe(true);
   expect(undoEngineering(next).present).toBe(initial.present);
 });
 it('groups joined engineering paths without dropping either physical length',()=>{
   const initial=createEditSession(result([line('a',0,0,20,0),line('b',20,0,20,20)]),{spatial:{routeLengthsMm:{a:1000,b:2000}}});
   const [a,b]=projectUnifiedCad(initial.present).edits;
   const joined=joinNativePolylines(a.native!,b.native!);
   const next=dispatchEngineering(initial,{type:'native-transaction',intent:{kind:'join',sources:['a','b']},commands:[{id:'a',before:a,after:{...a,native:joined}},{id:'b',before:b}]});
   expect(projectUnifiedCad(next.present).edits).toHaveLength(1);
   expect(editedModel(next.present).spatial.routes.map(r=>r.lengthMm)).toEqual([1000,2000]);
   expect(undoEngineering(next).present).toBe(initial.present);
 });
 it('native fillet modifies engineering geometry and creates an engineering fitting',()=>{
   const initial=createEditSession(result([line('a',0,0,20,0),line('b',20,0,20,20)]));
   const [a,b]=projectUnifiedCad(initial.present).edits;
   const [left,right,arc]=filletNativeLines(a.native!,b.native!,5);
   const added:CadPathEdit={...a,pathId:'new-elbow',native:arc};
   const next=dispatchEngineering(initial,{type:'native-transaction',intent:{kind:'fillet',sources:['a','b']},commands:[{id:'a',before:a,after:{...a,native:left}},{id:'b',before:b,after:{...b,native:right}},{id:added.pathId,after:added}]});
   expect(editedModel(next.present).components.some(c=>c.kind==='elbow')).toBe(true);
   expect(editableRoutes(next.present)).toHaveLength(3);
 });
 it('moves native and engineering entities in a single mixed-selection transaction',()=>{
   const initial=createEditSession(result([line('a',0,0,20,0)]));
   const native=draftNativePath('rectangle',[p(30,30),p(60,60)]);
   const edit:CadPathEdit={pathId:'cad-local-path-1-12345678901234567890123456789012',pageNumber:1,pathSha256:'sha256:'+'0'.repeat(64),x:0,y:0,hidden:false,native,nativeOrder:0};
   const withCad=dispatchEngineering(initial,{type:'native-transaction',commands:[{id:edit.pathId,after:edit}]});
   const next=dispatchEngineering(withCad,{type:'batch',commands:[{type:'transform',routeIds:['a'],delta:p(5,10)},{type:'native-transaction',commands:[{id:edit.pathId,before:edit,after:{...edit,x:5,y:10}}]}]});
   expect(editableRoutes(next.present)[0].curve).toEqual(line('a',5,10,25,10).curve);
   expect(next.present.cadEdits?.[edit.pathId].x).toBe(5);
   expect(undoEngineering(next).present).toBe(withCad.present);
 });
 it('hiding a pipe does not delete its physical engineering quantity',()=>{
   const initial=createEditSession(result([line('a',0,0,20,0)]));
   const a=projectUnifiedCad(initial.present).edits[0];
   const next=dispatchEngineering(initial,{type:'native-transaction',commands:[{id:a.pathId,before:a,after:{...a,hidden:true}}]});
   expect(projectUnifiedCad(next.present).edits[0].hidden).toBe(true);
   expect(editedModel(next.present).result.routes).toHaveLength(1);
 });
});
