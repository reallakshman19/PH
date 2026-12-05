import {describe,it,expect} from 'vitest';
import {nativeEditsToRoutes} from './nativeInterop';
import {draftNativePath} from '../engineering-canvas/nativePaths';
import type {CadPathEdit} from '../cad-geometry/cadProjectCodec';
const p=(x:number,y:number)=>({x,y});
describe('Canvas CAD interoperability',()=>{
  it('converts authored native paths with their placement, keeping original data unchanged',()=>{
    const native=draftNativePath('line',[p(0,0),p(20,0)]);
    const edit:CadPathEdit={pageNumber:1,pathId:'cad-local-path-1-12345678901234567890123456789012',pathSha256:'sha256:'+'0'.repeat(64),native,nativeOrder:0,x:5,y:10,hidden:false};
    const routes=nativeEditsToRoutes([edit],1,{x:0,y:0,width:100,height:100});
    expect(routes).toHaveLength(1);
    expect(routes[0].curve).toEqual({kind:'line',line:{a:p(5,10),b:p(25,10)}});
    expect(nativeEditsToRoutes([edit],1,{x:0,y:0,width:100,height:100})[0].id).toBe(routes[0].id);
    expect(nativeEditsToRoutes([{...edit,hidden:true}],1,{x:0,y:0,width:100,height:100})).toEqual([]);
    expect(edit.native?.subpaths[0].points[0]).toEqual(p(0,0));
  });
});
