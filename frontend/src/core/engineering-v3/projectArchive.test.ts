import {describe,it,expect} from 'vitest';
import {profileForRegion,type AcquiredRegion,type RegionResult} from './contracts';
import {createEditSession,dispatchEngineering,editedModel} from './editing';
import {decodeArchive,encodeArchive,isArchiveGeometryOmitted,makeArchive,regionStorageKey,sessionDocument,stripBulkSourceGeometry} from './projectArchive';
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
  it('keeps crop-local raster IDs and revision-local page geometry separate in compact archives',()=>{
    function saved(id:string,revision:string,x:number,pathX:number){
      const base=scene(),a=base.acquired;
      const points=[{x:pathX,y:10},{x:pathX+10,y:10}];
      a.input={...a.input,revision,region:{...a.input.region,id,pageId:'stable-page-id',rect:{...a.input.region.rect,x}}};
      a.raster=[{id:'raster/0',points:[{x:x+10,y:50},{x:x+20,y:50}],graphicalWidthPt:3}];
      a.paths=[{id:'page-path/0',paintingOp:'stroke',strokeWidth:1,subpaths:[{points,isClosed:false,
        operations:[{type:'move',point:points[0]},{type:'line',point:points[1]}]}]}];
      a.text=[{id:'text/0',text:revision,x:pathX,y:10,width:20,height:5,fontSize:5,angleRad:0}];
      return createEditSession(base);
    }
    const left=saved('left','first-revision',0,35);
    const right=saved('right','first-revision',100,35);
    const newer=saved('left','second-revision',0,65);
    // Same path/text IDs are valid across revisions, same raster ID is valid across crops.
    const sessions=[left,right,newer];
    const archive=makeArchive('d',new Map(sessions.map(s=>[regionStorageKey(s.present.base),s])));
    const encoded=encodeArchive(archive),compacted=JSON.parse(encoded);
    expect(Object.keys(compacted.sharedSources)).toHaveLength(2);
    const {archive:decoded,notes}=decodeArchive(encoded);
    expect(notes).toEqual([]);
    expect(decoded.regions.map(r=>r.document.base.acquired)).toEqual(sessions.map(s=>s.present.base.acquired));
  });
  it('marks a slim archive as requiring raw geometry reacquisition after reopen',()=>{
    const session=createEditSession(scene());
    const archive=makeArchive('d',new Map([[regionStorageKey(session.present.base),session]]));
    expect(isArchiveGeometryOmitted(session.present.base.acquired)).toBe(false);
    const loaded=decodeArchive(encodeArchive(stripBulkSourceGeometry(archive))).archive.regions[0].document;
    expect(loaded.base.acquired.archiveGeometryOmitted).toBe(true);
    expect(isArchiveGeometryOmitted(loaded.base.acquired)).toBe(true);
    expect(loaded.base.routes).toEqual(session.present.base.routes);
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
