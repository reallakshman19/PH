import {describe,it,expect} from 'vitest';
import {captureEngineeringProject,engineeringSessions,installEngineeringProject} from './sharedProject';
import {profileForRegion,type AcquiredRegion,type RegionResult} from './contracts';
import {createEditSession} from './editing';
import {makeArchive,regionStorageKey} from './projectArchive';
describe('common Canvas V3 project snapshot',()=>{
  it('rebinds source identity without changing the saved geometry or parameters',()=>{
    const acquired:AcquiredRegion={input:{documentId:'old',revision:'old',region:{id:'r',name:'R',pageNumber:1,view:'plan',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
    const result:RegionResult={acquired,profile:profileForRegion(acquired.input.region),routes:[{id:'p',kind:'centerline',sourceIds:[],curve:{kind:'line',line:{a:{x:1,y:2},b:{x:10,y:20}}}}],remainingPathIds:[],notes:[]};
    const session=createEditSession(result,{spatial:{routeLengthsMm:{p:3000}}});
    installEngineeringProject(makeArchive('old',new Map([[regionStorageKey(result),session]])),'new');
    const loaded=[...engineeringSessions('new').values()][0].present;
    expect(loaded.base.acquired.input.documentId).toBe('new');
    expect(loaded.base.acquired.input.revision).toBe('new');
    expect(loaded.base.routes).toEqual(result.routes);
    expect(loaded.options.spatial?.routeLengthsMm?.p).toBe(3000);
    expect(result.acquired.input.documentId).toBe('old');
  });
  it('F3: captures and installs sessions whose activeRevisionId differs from documentId',async ()=>{
    const acquired:AcquiredRegion={input:{documentId:'doc-f3',revision:'rev-99',region:{id:'r3',name:'R3',pageNumber:1,view:'plan',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:50,height:50}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
    const result:RegionResult={acquired,profile:profileForRegion(acquired.input.region),routes:[],remainingPathIds:[],notes:[]};
    const session=createEditSession(result);
    engineeringSessions('doc-f3').set(regionStorageKey(result),session);
    const stale = { ...result, acquired: { ...acquired, input: { ...acquired.input, revision: 'doc-f3' } } };
    const staleSession = createEditSession(stale);
    staleSession.present.serial = 99;
    engineeringSessions('doc-f3').set(regionStorageKey(stale), staleSession);
    const captured=await captureEngineeringProject('doc-f3','rev-99');
    expect(await captureEngineeringProject('doc-f3','wrong-revision')).toBeUndefined();
    expect(captured?.regions).toHaveLength(1);
    expect(captured?.regions[0].document.base.acquired.input.revision).toBe('rev-99');
    installEngineeringProject(captured!,'doc-f3-rebound','new-active-revision');
    const rebound = [...engineeringSessions('doc-f3-rebound').values()];
    expect(rebound).toHaveLength(1);
    expect(rebound[0].present.base.acquired.input.revision).toBe('new-active-revision');
  });
});
