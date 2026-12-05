import { describe, expect, it } from 'vitest';
import type { AcquiredRegion } from './contracts';
import { dispatchRegionBatch, dispatchRegionRecognition } from './regionDispatcher';
import { buildEngineeringModel } from './engineering';
import { encodeArchive, decodeArchive, makeArchive } from './projectArchive';
import { deriveQuantities } from './quantities';
import { exportV3Coordinates } from './coordinateExport';
import type { SourceRegion } from '../engineering-workspace/sourceRegions';

const region: SourceRegion={
  id:'assembly',name:'Section A-A',pageNumber:1,rect:{x:0,y:0,width:100,height:100},
  view:'assembly-section',scale:'scaled',lines:'paired-outlines',
  recognition:{purpose:'piping',representation:'pipe-od',advanced:{connectBranches:true}},
};
function acquire(r:SourceRegion):AcquiredRegion{
  return {input:{documentId:'source',revision:'v1',region:r},paths:[],text:[],ocr:[],notes:[],
    raster:[
      {id:'left',points:[{x:20,y:10},{x:20,y:90}]},
      {id:'right',points:[{x:30,y:10},{x:30,y:90}]},
    ]};
}

describe('V3 assembly cut is an editable orthographic drawing, not a physical pipe cut',()=>{
  it('pairs 2D linework with source lineage and does not infer components, dimensions or exportable XYZ',async()=>{
    const run=await dispatchRegionRecognition({documentId:'source',revisionId:'v1',region,acquiredOverride:acquire(region)});
    expect(run.errors).toEqual([]);
    expect(run.profile).toMatchObject({primaryEngine:'assembly-section-v3',targets:['native-geometry','dimensions']});
    expect(run.regionResult!.routes).toHaveLength(1);
    const [route]=run.regionResult!.routes;
    expect(route).toMatchObject({kind:'paired-boundary',sourceIds:['left/0','right/0'],
      curve:{kind:'line',line:{a:{x:25,y:10},b:{x:25,y:90}}}});
    expect(run.regionResult!.section).toBeUndefined();
    const model=buildEngineeringModel(run.regionResult!,{
      spatial:{mmPerPt:10,modelOrigin:{x:1,y:2,z:3},routeLengthsMm:{[route.id]:1000}},
      topology:{autoJoin:true,joinSheetMm:200},anchors:{a:{x:1,y:2,z:3}},
    });
    expect(model.associated.lengths).toEqual({});
    expect(model.spatial.routes).toEqual([]);
    expect(model.components).toEqual([]);
    expect(model.topology.joins).toEqual([]);
    expect(deriveQuantities(model).items).toEqual([]);
    expect(exportV3Coordinates(model).rows).toEqual([]);
    expect(run.downstreamUpdates).toEqual(['canvas']);

    const archive=decodeArchive(encodeArchive(makeArchive('source',new Map([['A',run.session!]])))).archive;
    const reopened=archive.regions[0].document;
    expect(reopened.base.profile.view).toBe('assembly-section');
    expect(reopened.base.routes).toEqual(run.regionResult!.routes);
  });
  it('does not reinterpret the adjacent Pipe Cross-Section as an assembly in a batch',async()=>{
    const cut:SourceRegion={...region,id:'cut',name:'Pipe Cut',view:'section',rect:{x:100,y:0,width:100,height:100}};
    const batch=await dispatchRegionBatch({documentId:'source',revisionId:'v1',selectedRegions:[region,cut]});
    expect(batch.errorsByRegion.size).toBe(0);
    expect(batch.resultsByRegion.get('assembly')?.profile.primaryEngine).toBe('assembly-section-v3');
    expect(batch.resultsByRegion.get('cut')?.profile.primaryEngine).toBe('section-v3');
    expect(batch.resultsByRegion.get('cut')?.regionResult?.routes).toEqual([]);
  });
});
