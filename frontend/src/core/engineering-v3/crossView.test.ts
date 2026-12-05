import {describe,it,expect} from 'vitest';
import {fuseViews,viewNodeKey} from './crossView';
import {associateLengths,type DimensionCandidate} from './dimensions';
import {buildEngineeringModel} from './engineering';
import {profileForRegion,type AcquiredRegion,type RegionResult,type Route} from './contracts';
function model(view:'plan'|'elevation',id:string){
  const acquired:AcquiredRegion={input:{documentId:'doc',revision:'1',region:{id,name:id,pageNumber:1,view,scale:'scaled',lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
  const route:Route={id:'r',kind:'centerline',sourceIds:['r'],curve:{kind:'line',line:{a:{x:0,y:0},b:{x:10,y:-5}}}};
  const result:RegionResult={acquired,profile:profileForRegion(acquired.input.region),routes:[route],remainingPathIds:[],notes:[]};
  return buildEngineeringModel(result,{spatial:{mmPerPt:10},topology:{autoJoin:false}});
}
describe('V3 dimension association and view fusion',()=>{
  it('associates a unique dimension and allows manual replacement or removal',()=>{
    const c:DimensionCandidate={id:'1',valueMm:3000,routeId:'r',labelId:'text',dimensionPathId:'line',offsetPt:10,endpointErrorPt:0,score:1};
    expect(associateLengths([c]).lengths).toEqual({r:3000});
    expect(associateLengths([c],{r:2500}).lengths).toEqual({r:2500});
    expect(associateLengths([c],{r:undefined}).lengths).toEqual({});
    expect(associateLengths([c,{...c,id:'2',routeId:'s'}]).lengths).toEqual({});
  });
  it('combines plan and elevation axes only for linked nodes in a common frame',()=>{
    const a=model('plan','p'),b=model('elevation','e'),ae=a.topology.graph.edges[0],be=b.topology.graph.edges[0];
    const links=[{id:'1',a:{viewId:'p',nodeId:ae.start},b:{viewId:'e',nodeId:be.start}},
      {id:'2',a:{viewId:'p',nodeId:ae.end},b:{viewId:'e',nodeId:be.end}}];
    const views=[{id:'p',model:a,frameId:'plant'},{id:'e',model:b,frameId:'plant'}];
    const f=fuseViews(views,links,'plant'),end=f.solved.coordinates[f.nodeGroups[viewNodeKey(links[1].a)]];
    expect(end.x).toBeCloseTo(100);expect(end.y).toBeCloseTo(50);expect(end.z).toBeCloseTo(50);
    const local=fuseViews(views,links);
    expect(local.solved.coordinates[local.nodeGroups[viewNodeKey(links[1].a)]]).toEqual({});
  });
});
