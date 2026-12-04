import {describe,it,expect,afterEach} from 'vitest';
import {makeStandaloneCad,parseStandaloneCad,useStandaloneCad,activeCadSheet,type CadSheet} from './standaloneDocument';
import {draftNativePath} from './nativePaths';
import {useSessionStore,getDocumentSessionGeneration} from '../session/store';
import {captureDocumentMutationOwner} from '../session/mutationOwner';
import {restoreStandaloneCadEdits,useCadProjectEdits,executeCadEdit,stepCadEditHistory} from '../cad-modeling/cadProjectEditsStore';
import type {CadPathEdit} from '../cad-geometry/cadProjectCodec';

const sheet:CadSheet={id:'drawing-a',title:'Standalone',width:841.89,height:595.28,grid:true,snap:true,
  calibration:{unit:'mm',scaleRatio:50,precision:1}};
const entity:CadPathEdit={pageNumber:1,pathId:'cad-local-path-1-'+'a'.repeat(32),
  pathSha256:'sha256:'+'b'.repeat(64),x:12,y:3,hidden:false,nativeOrder:0,
  transform:[0,1,-1,0,50,50],native:draftNativePath('circle',[{x:100,y:100},{x:120,y:100}])};
describe('standalone CAD document',()=>{
  const originalSession=useSessionStore.getState(),originalCad=useStandaloneCad.getState(),originalEdits=useCadProjectEdits.getState();
  afterEach(()=>{useSessionStore.setState(originalSession);useStandaloneCad.setState(originalCad);useCadProjectEdits.setState(originalEdits);});
  it('round-trips an empty or populated sheet without any PDF digest',()=>{
    expect(parseStandaloneCad(JSON.parse(JSON.stringify(makeStandaloneCad(sheet,[])))).entities).toEqual([]);
    const file=parseStandaloneCad(JSON.parse(JSON.stringify(makeStandaloneCad(sheet,[entity]))));
    expect(file.sheet).toEqual(sheet);
    expect(file.entities[0].native?.analytic).toEqual(entity.native?.analytic);
    expect(file.entities[0].transform).toEqual(entity.transform);
    expect(file.entities[0].pathId).toBe(entity.pathId);
    expect(file).not.toHaveProperty('sourcePdfSha256');
  });
  it('rejects source-linked entries and invalid settings',()=>{
    expect(()=>makeStandaloneCad(sheet,[{...entity,pathId:'cad-op-path-1-1',native:undefined,nativeOrder:undefined}])).toThrow();
    expect(()=>makeStandaloneCad({...sheet,width:0},[])).toThrow();
    expect(()=>makeStandaloneCad(sheet,[entity,entity])).toThrow();
  });
  it('uses the shared transaction store without PDF bytes and isolates later sessions',()=>{
    useSessionStore.setState({workingBytes:null,originalBytes:null,activeRevisionId:null});
    useStandaloneCad.setState({generation:getDocumentSessionGeneration(),sheet});
    restoreStandaloneCadEdits([],false);
    const owner=captureDocumentMutationOwner();
    executeCadEdit(owner,{id:entity.pathId,after:entity});
    expect(useCadProjectEdits.getState().edits).toEqual([entity]);
    stepCadEditHistory(owner,'undo');
    expect(useCadProjectEdits.getState().edits).toEqual([]);
    stepCadEditHistory(owner,'redo');
    expect(useCadProjectEdits.getState().edits).toEqual([entity]);
    useStandaloneCad.setState({generation:getDocumentSessionGeneration()-1,sheet});
    expect(activeCadSheet()).toBeNull();
    expect(()=>executeCadEdit(owner,{id:entity.pathId,before:entity})).toThrow();
  });
});
