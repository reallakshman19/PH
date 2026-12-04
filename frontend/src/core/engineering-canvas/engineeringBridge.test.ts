import {describe,it,expect} from 'vitest';
import {nativeEngineeringSnapshot,reviewNativeNts} from './engineeringBridge';
import {draftNativePath,materializeNativePath,nativeContentPath} from './nativePaths';
import {NativePathScene} from './pathScene';
import {frameForRect} from './cadContent';
import {toEngineeringObject,parseEngineeringProject} from '../engineering-workspace/projectCodec';
import {reviewMtoRows} from '../engineering-workspace/regionMto';
import type {SourceRegion} from '../engineering-workspace/sourceRegions';
import {getCanvasGeometryKind} from '../cad-modeling/canvasPresentation';

const p=(x:number,y:number)=>({x,y});
const rect={x:0,y:0,width:200,height:200};
const region:SourceRegion={id:'region-00000000-0000-4000-8000-000000000001',pageNumber:1,name:'NTS',rect,view:'plan',scale:'nts',lines:'centerline'};
const a=materializeNativePath('cad-a',draftNativePath('line',[p(10,20),p(40,20)]));
const b=materializeNativePath('cad-b',draftNativePath('line',[p(50,20),p(80,20)]));
const scene=new NativePathScene([a,b]);
describe('native CAD to existing engineering engines',()=>{
  it('uses live placed geometry and existing NTS sheet gap logic without physical scale',()=>{
    const entities=scene.query(rect,new Map([['cad-b',{x:2,y:0,hidden:false}]]));
    const result=reviewNativeNts(entities,region,6);
    expect(result.count).toBe(2);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].gapMm).toBeCloseTo(12*25.4/72,10);
    expect(result.candidates[0].reason).toBe('line or bore missing');
    expect(()=>reviewNativeNts(entities,{...region,scale:'scaled'},6)).toThrow();
  });
  it('preserves explicitly entered tags and snapshot lineage through the existing MTO codec',()=>{
    const entity=scene.get('cad-a',new Map([['cad-a',{x:10,y:5,hidden:false}]]))!;
    const raw=nativeEngineeringSnapshot(entity,rect,1,'P-100');
    const obj=toEngineeringObject(raw,'eng-native-a','trace');
    const hash='sha256:'+'a'.repeat(64);
    const parsed=parseEngineeringProject(JSON.parse(JSON.stringify({version:1,sourcePdfSha256:hash,objects:[obj],calibrations:{}})),hash).objects[0];
    expect(parsed.data.points).toEqual([20,25,50,25]);
    expect(parsed.data.cadSourcePathId).toBe('cad-a');
    expect(getCanvasGeometryKind(parsed)).toBe('shapes');
    const grid={columns:['Tag','Description'],rows:[[{native:'P-100',candidate:''},{native:'Pipe item',candidate:''}]]};
    expect(reviewMtoRows(grid,{tag:0,description:1,quantity:-1},[parsed],1)[0].link).toEqual({id:'eng-native-a',kind:'shapes'});
  });
  it('requires explicit pipe inputs and preserves them in the existing contract',()=>{
    const entity=scene.get('cad-a',new Map())!;
    const pipe={calibration:{scaleRatio:50,unit:'mm' as const,precision:1},boreMm:100,elevationZ:2500};
    const obj=toEngineeringObject(nativeEngineeringSnapshot(entity,rect,1,'L-10',pipe),'eng-pipe-a','trace');
    expect(getCanvasGeometryKind(obj)).toBe('piping');
    expect(obj.data).toMatchObject({branchName:'L-10',boreMm:100,elevationZ:2500,dimensionScale:50,routingMode:'plan'});
    expect(()=>nativeEngineeringSnapshot(entity,rect,1,'L-10',{...pipe,boreMm:0})).toThrow();
  });
  it('does not turn text frames, analytic curves or region-crossing paths into centerlines',()=>{
    const text=materializeNativePath('text',nativeContentPath({...frameForRect({x:10,y:10,width:30,height:10}),kind:'text',text:'DN100'}));
    const circle=materializeNativePath('circle',draftNativePath('circle',[p(50,50),p(60,50)]));
    const other=new NativePathScene([text,circle,a]);
    const result=reviewNativeNts(other.query(rect,new Map()),region,6);
    expect(result.unsupported).toBe(2);
    expect(()=>nativeEngineeringSnapshot(scene.get('cad-a',new Map())!,{x:0,y:0,width:20,height:30},1,'X')).toThrow();
  });
});
