import {describe,it,expect} from 'vitest';
import type {AcquiredRegion,RegionResult,Route} from './contracts';
import {profileForRegion} from './contracts';
import {createEditSession,dispatchEngineering,editedModel} from './editing';
import {deriveQuantities,QuantityIndex,quantitiesCsv} from './quantities';
const route:Route={id:'p',kind:'thick-stroke',sourceIds:['p'],graphicalWidthPt:10,curve:{kind:'line',line:{a:{x:0,y:0},b:{x:30,y:0}}}};
function result(scale:'nts'|'scaled'):RegionResult{
  const acquired:AcquiredRegion={input:{documentId:'d',revision:'1',region:{id:'r',name:'r',pageNumber:1,view:'plan',scale,lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
  return {acquired,profile:profileForRegion(acquired.input.region),routes:[route],remainingPathIds:[],notes:[]};
}
describe('V3 live engineering quantities',()=>{
  it('does not treat NTS geometry or graphical width as physical quantities',()=>{
    const s=createEditSession(result('nts'));
    const q=deriveQuantities(editedModel(s.present));
    expect(q.unknownPipeLengthCount).toBe(1);expect(q.knownPipeLengthMm).toBe(0);
    expect(q.items[0].lengthMm).toBeUndefined();expect(q.items[0].metalVolumeMm3).toBeUndefined();
  });
  it('recomputes physical quantities after length and attribute edits',()=>{
    let s=createEditSession(result('nts'));
    s=dispatchEngineering(s,{type:'attributes',routeId:'p',patch:{outsideDiameterMm:100,wallThicknessMm:5,boreMm:80}});
    s=dispatchEngineering(s,{type:'length',routeId:'p',lengthMm:3000});
    const q=deriveQuantities(editedModel(s.present));
    expect(q.knownPipeLengthMm).toBe(3000);expect(q.items[0].metalVolumeMm3).toBeCloseTo(Math.PI*5*95*3000);
    expect(quantitiesCsv(q)).toContain('3000');
  });
  it('reports a scaled plan projection separately from unknown physical depth',()=>{
    const s=createEditSession(result('scaled'),{spatial:{mmPerPt:10}});
    const q=deriveQuantities(editedModel(s.present));
    expect(q.projectedPipeLengthMm).toBe(300);expect(q.knownPipeLengthMm).toBe(0);
  });
  it('updates one region contribution without duplicating it',()=>{
    const s=createEditSession(result('nts')),a=dispatchEngineering(s,{type:'length',routeId:'p',lengthMm:1000}),b=dispatchEngineering(s,{type:'length',routeId:'p',lengthMm:2000});
    const i=new QuantityIndex();i.update('r1',editedModel(a.present));i.update('r2',editedModel(a.present));i.update('r1',editedModel(b.present));
    expect(i.summary().knownPipeLengthMm).toBe(3000);expect(i.summary().items).toHaveLength(2);
  });
});
