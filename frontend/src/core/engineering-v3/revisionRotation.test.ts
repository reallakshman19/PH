import {describe,it,expect} from 'vitest';
import {rotateV3Document} from './revisionRotation';
import {createEditSession,editableRoutes} from './editing';
import {interpretSpatial} from './spatial';
import type {RegionResult} from './contracts';
const result:RegionResult={acquired:{input:{documentId:'doc',revision:'r1',region:{id:'piping',name:'Piping',pageNumber:1,rect:{x:10,y:20,width:100,height:100},view:'plan',scale:'scaled',lines:'centerline'}},paths:[],text:[],ocr:[],raster:[],notes:[]},profile:{view:'plan',representation:'centerline',source:'native',scale:'scaled',tolerancePt:.35,minPairWidthPt:1,maxPairWidthPt:50,thickStrokePt:2},routes:[{id:'pipe',kind:'centerline',curve:{kind:'line',line:{a:{x:20,y:30},b:{x:70,y:30}}},sourceIds:[]}],remainingPathIds:[],notes:[]};
describe('revision-owned V3 route rotation',()=>{
  it('preserves editable route identities and physical world coordinates',()=>{
    const doc=createEditSession(result,{spatial:{mmPerPt:2,modelOrigin:{x:100,y:200,z:300},routeLengthsMm:{pipe:100}}}).present;
    const warnings:string[]=[];
    const next=rotateV3Document(doc,{pageIndex:0,angle:90,width:300,height:400},warnings)!;
    expect(warnings).toEqual([]);
    expect(editableRoutes(next)[0]).toMatchObject({id:'pipe',curve:{kind:'line',line:{a:{x:370,y:20},b:{x:370,y:70}}}});
    const before=interpretSpatial(doc.base,doc.options.spatial).routes[0],after=interpretSpatial(next.base,next.options.spatial).routes[0];
    expect(after.start.x).toBeCloseTo(before.start.x!);expect(after.start.y).toBeCloseTo(before.start.y!);
    expect(after.end.x).toBeCloseTo(before.end.x!);expect(after.end.y).toBeCloseTo(before.end.y!);expect(after.lengthMm).toBe(100);
    expect(doc.base.acquired.input.region.rect).toEqual({x:10,y:20,width:100,height:100});
  });
});
