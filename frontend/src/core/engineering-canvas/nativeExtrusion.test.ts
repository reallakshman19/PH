import {describe,it,expect} from 'vitest';
import {nativeExtrusionProfile,PROFILE_CHORD_ERROR_PT} from './nativeExtrusion';
import {draftNativePath,materializeNativePath,nativeContentPath,parseNativePathData} from './nativePaths';
import {NativePathScene} from './pathScene';
import {extrudeClosedLoopTo3D} from '../cad-3d/extrudeEngine';
import {serializeMeshToObj} from '../cad-3d/objExport';
import {serializeMeshToGltf} from '../cad-3d/gltfExport';
import {frameForRect} from './cadContent';

const p=(x:number,y:number)=>({x,y});
const scope={x:0,y:0,width:500,height:500};
function entity(data:ReturnType<typeof draftNativePath>){
  return new NativePathScene([materializeNativePath('profile',data)]).get('profile',new Map())!;
}
describe('native CAD profile integration with existing 3D engine',()=>{
  it('uses current transformed polygon, preserves identity and extrudes correct volume',()=>{
    const shape=materializeNativePath('profile',draftNativePath('rectangle',[p(10,10),p(30,20)]));
    const scene=new NativePathScene([shape]);
    const placed=scene.get('profile',new Map([['profile',{x:100,y:20,hidden:false,transform:[0,2,-2,0,50,0] as const}]]))!;
    const result=nativeExtrusionProfile(placed,scope);
    expect(result.approximate).toBe(false);
    expect(result.loop.edgeIds).toEqual(['profile']);
    expect(result.loop.area).toBeCloseTo(800,10);
    expect(result.loop.perimeter).toBeCloseTo(120,10);
    const mesh=extrudeClosedLoopTo3D(result.loop,{depth:5});
    expect(mesh.volume).toBe(4000);expect(mesh.surfaceArea).toBe(2200);
    expect(mesh.triangleCount).toBe(12);
    expect(mesh.bounds).toMatchObject({minX:110,minY:40,maxX:130,maxY:80,minZ:0,maxZ:5});
    expect(serializeMeshToObj(mesh)).toContain('v ');
    expect(JSON.parse(serializeMeshToGltf(mesh)).asset.version).toBe('2.0');
    expect(shape.subpaths[0].points[0]).toEqual(p(10,10));
  });
  it('tessellates a circle within the declared chord-error bound, without changing the source',()=>{
    const e=entity(draftNativePath('circle',[p(100,100),p(130,100)]));
    const result=nativeExtrusionProfile(e,scope),n=result.loop.vertices.length;
    expect(result.approximate).toBe(true);
    expect(30*(1-Math.cos(Math.PI/n))).toBeLessThanOrEqual(PROFILE_CHORD_ERROR_PT);
    expect(Math.abs(result.loop.area-Math.PI*900)/(Math.PI*900)).toBeLessThan(.01);
    expect(e.renderShape.analytic?.rx).toBe(30);
    const mesh=extrudeClosedLoopTo3D(result.loop,{depth:10});
    expect(mesh.volume).toBeCloseTo(result.loop.area*10,1);
  });
  it('rejects open paths, open arcs, self-intersections and content selection envelopes',()=>{
    expect(()=>nativeExtrusionProfile(entity(draftNativePath('line',[p(10,10),p(20,20)])),scope)).toThrow();
    expect(()=>nativeExtrusionProfile(entity(draftNativePath('arc',[p(100,100),p(130,100),p(100,130)])),scope)).toThrow();
    const bow=parseNativePathData({paintingOp:'stroke',strokeWidth:1,subpaths:[{operations:[
      {type:'move',point:p(10,10)},{type:'line',point:p(50,50)},{type:'line',point:p(10,50)},{type:'line',point:p(50,10)},{type:'close'}]}]});
    expect(()=>nativeExtrusionProfile(entity(bow),scope)).toThrow();
    const text=nativeContentPath({...frameForRect({x:10,y:10,width:20,height:10}),kind:'text',text:'Label'});
    expect(()=>nativeExtrusionProfile(entity(text),scope)).toThrow();
    expect(()=>nativeExtrusionProfile(entity(draftNativePath('rectangle',[p(10,10),p(600,50)])),scope)).toThrow();
  });
});
