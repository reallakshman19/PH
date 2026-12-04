import {describe,it,expect} from 'vitest';
import {profileForRegion,type AcquiredRegion,type RegionResult} from './contracts';
import {createEditSession,dispatchEngineering,editedModel} from './editing';
import {decodeArchive,encodeArchive,makeArchive,regionStorageKey,sessionDocument} from './projectArchive';
function scene():RegionResult{
  const acquired:AcquiredRegion={input:{documentId:'d',revision:'r',region:{id:'a',name:'A',pageNumber:1,view:'plan',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
  return {acquired,profile:profileForRegion(acquired.input.region),routes:[{id:'p',kind:'centerline',sourceIds:['p'],curve:{kind:'line',line:{a:{x:0,y:0},b:{x:50,y:0}}}}],remainingPathIds:[],notes:[]};
}
describe('V3 portable project',()=>{
  it('roundtrips edits and explicitly cleared lengths',()=>{
    let s=createEditSession(scene(),{spatial:{routeLengthsMm:{p:1000}}});
    s=dispatchEngineering(s,{type:'length',routeId:'p',lengthMm:undefined});
    s=dispatchEngineering(s,{type:'attributes',routeId:'p',patch:{boreMm:150}});
    const a=makeArchive('d',new Map([[regionStorageKey(s.present.base),s]])),loaded=decodeArchive(encodeArchive(a)).archive;
    const doc=sessionDocument(loaded.regions[0].document).present;
    expect(Object.hasOwn(doc.overlay.lengths,'p')).toBe(true);
    expect(editedModel(doc).spatial.routes[0].lengthMm).toBeUndefined();
    expect(editedModel(doc).components[0].attributes.boreMm).toBe(150);
  });
  it('opens earlier single-region JSON projects',()=>{
    const s=createEditSession(scene());expect(decodeArchive(JSON.stringify(s.present)).archive.regions).toHaveLength(1);
  });
  it('recovers usable regions when another member is malformed',()=>{
    const s=createEditSession(scene()),a=makeArchive('d',new Map([['a',s]]));
    const parsed=decodeArchive(JSON.stringify({...a,regions:[...a.regions,{key:'bad',document:{}}]}));
    expect(parsed.archive.regions).toHaveLength(1);expect(parsed.notes).toHaveLength(1);
  });
});
