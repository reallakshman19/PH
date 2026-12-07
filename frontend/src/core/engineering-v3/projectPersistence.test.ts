import {describe,it,expect} from 'vitest';
import {changedEngineeringRegions} from './projectPersistence';
import {createEditSession} from './editing';
import {profileForRegion,type AcquiredRegion,type RegionResult} from './contracts';
import {makeArchive,regionStorageKey} from './projectArchive';
describe('revision-region storage snapshot',()=>{
  it('keeps independent immutable region identities and revision keys',()=>{
    const acquired:AcquiredRegion={input:{documentId:'doc',revision:'r1',region:{id:'a',name:'A',pageNumber:1,view:'plan',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:50,height:50}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
    const first:RegionResult={acquired,profile:profileForRegion(acquired.input.region),routes:[],remainingPathIds:[],notes:[]};
    const second={...first,acquired:{...acquired,input:{...acquired.input,revision:'r2'}}};
    const a=createEditSession(first),b=createEditSession(second);
    const snapshot=makeArchive('doc',new Map([[regionStorageKey(first),a],[regionStorageKey(second),b]]));
    const rows=changedEngineeringRegions(snapshot);
    expect(rows).toHaveLength(2);
    expect(rows[0].document).toBe(a.present);
    expect(rows[1].document).toBe(b.present);
    expect(rows[0].key).not.toBe(rows[1].key);
  });
});
