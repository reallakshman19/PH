import {describe,it,expect} from 'vitest';
import {measureCadEntity,calibrationForRegion,measureCadEntityForDisplay,measureCadSpanForDisplay} from './cadMeasurement';
import {draftNativePath,materializeNativePath,nativeContentPath} from './nativePaths';
import {measureCurveLength} from './curveLength';
import {NativePathScene} from './pathScene';
import {frameForRect} from './cadContent';
import type {SourceRegion} from '../engineering-workspace/sourceRegions';

const p=(x:number,y:number)=>({x,y});
const scope={x:0,y:0,width:400,height:400};
const cal={scaleRatio:72/25.4,unit:'mm' as const,precision:2}; // 1 model mm per sheet point.
const region:SourceRegion={id:'region-00000000-0000-4000-8000-000000000001',name:'Scaled plan',pageNumber:1,rect:scope,view:'plan',scale:'scaled',lines:'drafting',
  calibration:[{span:[p(10,10),p(110,10)],printedMm:500},{span:[p(10,10),p(10,110)],printedMm:500}]};
describe('Canvas shared calibration',()=>{
  it('reuses saved region witnesses and never assigns scale to NTS',()=>{
    expect(calibrationForRegion(region)?.scaleRatio).toBeCloseTo(5*72/25.4,12);
    expect(calibrationForRegion({...region,scale:'nts'})).toBeUndefined();
    expect(calibrationForRegion({...region,calibration:undefined})).toBeUndefined();
  });
  it('measures current transformed line geometry in the configured unit',()=>{
    const path=materializeNativePath('line',draftNativePath('line',[p(10,10),p(13,14)]));
    const scene=new NativePathScene([path]);
    const entity=scene.get('line',new Map([['line',{x:50,y:50,hidden:false,transform:[0,2,-2,0,40,0] as const}]]))!;
    expect(measureCadEntity(entity,scope,cal)?.length).toBeCloseTo(10,12);
    expect(measureCadEntity(entity,scope,{...cal,unit:'cm'})?.length).toBeCloseTo(1,12);
    expect(measureCadEntity(entity,{x:0,y:0,width:10,height:10},cal)).toBeUndefined();
  });
  it('uses shared polygon area and perimeter, and analytic circle and arc parameters',()=>{
    const data=[draftNativePath('rectangle',[p(10,10),p(30,20)]),draftNativePath('circle',[p(100,100),p(110,100)]),
      draftNativePath('arc',[p(100,100),p(110,100),p(100,110)])];
    const scene=new NativePathScene(data.map((d,i)=>materializeNativePath(String(i),d)));
    const measured=data.map((_,i)=>measureCadEntity(scene.get(String(i),new Map())!,scope,cal)!);
    expect(measured[0].length).toBeCloseTo(60,12);expect(measured[0].area).toBeCloseTo(200,12);
    expect(measured[1].length).toBeCloseTo(20*Math.PI,12);expect(measured[1].area).toBeCloseTo(100*Math.PI,12);
    expect(measured[2].length).toBeCloseTo(5*Math.PI,12);expect(measured[2].area).toBeUndefined();
  });
  it('returns explicitly labelled sheet-point measurements without inventing a physical scale',()=>{
    const path=materializeNativePath('a',draftNativePath('line',[p(10,10),p(13,14)]));
    const entity=new NativePathScene([path]).get('a',new Map())!;
    expect(measureCadEntityForDisplay(entity,scope)).toMatchObject({basis:'drawing',unit:'pt',length:5});
    expect(measureCadSpanForDisplay(p(10,10),p(13,14))).toMatchObject({basis:'drawing',unit:'pt',value:5});
    expect(measureCadEntityForDisplay(entity,scope,cal)).toMatchObject({basis:'physical',unit:'mm',length:5});
    expect(measureCadEntityForDisplay(entity,scope,{...cal,scaleRatio:NaN})?.basis).toBe('drawing');
  });
  it('measures true cubic and elliptical lengths without chord conversion',()=>{
    const cubic={p0:p(10,10),p1:p(10,14),p2:p(14,14),p3:p(14,10)};
    expect(measureCurveLength({kind:'cubic',cubic})?.length).toBeCloseTo(8,9);
    const path=materializeNativePath('ellipse',draftNativePath('ellipse',[p(100,100),p(104,102)]));
    const e=path.analytic!;
    const result=measureCadEntityForDisplay(new NativePathScene([path]).get('ellipse',new Map())!,scope);
    expect(result?.length).toBeCloseTo(19.3768964411,7);
    expect(result?.approximate).toBe(true);
    const reversed=measureCurveLength({kind:'ellipse',ellipse:{...e,start:e.start+e.sweep,sweep:-e.sweep}});
    expect(reversed?.length).toBeCloseTo(result!.length!,9);
  });
  it('does not measure content envelopes, hidden entities or clipped source paths as complete linework',()=>{
    const path=materializeNativePath('content',nativeContentPath({...frameForRect({x:10,y:10,width:30,height:10}),kind:'text',text:'100 mm'}));
    const line=materializeNativePath('line',draftNativePath('line',[p(10,10),p(20,20)]));
    line.clips=[{rule:'nonzero',subpaths:line.subpaths}];
    const scene=new NativePathScene([path,line]);
    expect(measureCadEntity(scene.get('content',new Map())!,scope,cal)).toBeUndefined();
    expect(measureCadEntity(scene.get('line',new Map())!,scope,cal)).toBeUndefined();
    expect(scene.get('line',new Map([['line',{x:0,y:0,hidden:true}]]))).toBeUndefined();
  });
});
