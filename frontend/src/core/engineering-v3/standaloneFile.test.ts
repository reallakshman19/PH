import JSZip from 'jszip';
import {describe,expect,it} from 'vitest';
import type {CadPathEdit} from '../cad-geometry/cadProjectCodec';
import {draftNativePath} from '../engineering-canvas/nativePaths';
import {makeStandaloneCad,type CadSheet} from '../engineering-canvas/standaloneDocument';
import {dispatchEngineering,editedModel} from './editing';
import {encodeArchive,exportProjectZip,makeArchive,regionStorageKey} from './projectArchive';
import {convertStandaloneSelection,standaloneV3Session} from './standalone';
import {
 bindStandaloneV3Session,buildStandaloneV3Archive,exportStandaloneLegacyNativeFile,
 loadStandaloneCadFile,saveStandaloneV3File,STANDALONE_V3_SHEET_MEMBER,
} from './standaloneFile';

const sheet:CadSheet={id:'sketch-a',title:'Process loop',width:612,height:444,grid:true,snap:false,
 calibration:{unit:'cm',scaleRatio:27,precision:3}};
const edit:CadPathEdit={pageNumber:1,pathId:'cad-local-path-1-12345678901234567890123456789012',
 pathSha256:'sha256:'+'0'.repeat(64),x:0,y:0,hidden:false,nativeOrder:0,
 native:draftNativePath('line',[{x:11,y:25},{x:111,y:25}])};
const native=()=>standaloneV3Session(sheet,[edit]);
const olderArchive=()=>{const session=native();return makeArchive(sheet.id,new Map([[regionStorageKey(session.present.base),session]]));};

describe('portable standalone V3 Canvas file',()=>{
 it('roundtrips exact sheet metadata, authored geometry, and converted routes using the real ZIP',async()=>{
  const session=convertStandaloneSelection(native(),[edit.pathId]);
  const packed=await saveStandaloneV3File(sheet,session);
  const received=await loadStandaloneCadFile(packed);
  expect(received.source).toBe('v3');
  expect(received.sheet).toEqual(sheet);
  expect(received.session.present.cadEdits?.[edit.pathId]).toEqual(edit);
  expect(editedModel(received.session.present).result.routes).toEqual(editedModel(session.present).result.routes);
  expect(received.session.present.options.spatial?.mmPerPt).toBeCloseTo(sheet.calibration.scaleRatio*25.4/72);
 });
 it('imports legacy native JSON directly with its own sheet and no V2 editor',async()=>{
  const payload=makeStandaloneCad(sheet,[edit]);
  const received=await loadStandaloneCadFile(new Blob([JSON.stringify(payload)]));
  expect(received.source).toBe('v2-json');
  expect(received.sheet).toEqual(sheet);
  expect(received.session.present.cadEdits?.[edit.pathId]).toEqual(edit);
 });
 it('requires matching current sheet dimensions for old ZIP/JSON and retains current host settings',async()=>{
  const archive=olderArchive(),zip=await exportProjectZip(archive),json=new Blob([encodeArchive(archive)]);
  const current={...sheet,id:'sketch-b',title:'Current Canvas',grid:false,calibration:{unit:'mm' as const,scaleRatio:12,precision:1}};
  for(const old of [zip,json]){
   await expect(loadStandaloneCadFile(old)).rejects.toThrow('no sheet settings');
   await expect(loadStandaloneCadFile(old,{...current,width:900})).rejects.toThrow('matching');
   const restored=await loadStandaloneCadFile(old,current);
   expect(restored.sheet).toEqual(current);
   expect(restored.session.present.base.acquired.input).toMatchObject({
    documentId:current.id,revision:current.id,region:{id:`standalone-${current.id}`,name:current.title},
   });
   expect(restored.notes).toContain('Older V3 drawing: retained the current Canvas sheet settings.');
  }
 });
 it('rejects ambiguous legacy records with the same region identity',async()=>{
  const archive=olderArchive();
  archive.regions.push(archive.regions[0]);
  await expect(loadStandaloneCadFile(new Blob([encodeArchive(archive)]),sheet)).rejects.toThrow('unique region');
 });
 it('rejects substituted or invalid standalone sheet metadata without falling back',async()=>{
  for(const substitute of [{...sheet,id:'different'},{...sheet,height:500},{...sheet,width:47}]){
   const zip=new JSZip();
   zip.file('engineering-v3/project.json',encodeArchive(olderArchive()));
   zip.file(STANDALONE_V3_SHEET_MEMBER,JSON.stringify({format:'doc-hub-standalone-canvas',version:1,sheet:substitute}));
   await expect(loadStandaloneCadFile(await zip.generateAsync({type:'blob'}),sheet)).rejects.toThrow();
  }
 });
 it('validates the active sheet and routes before saving and rekeys imports without rewriting geometry',()=>{
  const original=native();
  expect(()=>buildStandaloneV3Archive({...sheet,id:'wrong'},original)).toThrow('does not belong');
  expect(()=>buildStandaloneV3Archive({...sheet,width:900},original)).toThrow('does not match');
  const newSheet={...sheet,id:'fresh-sheet',title:'Imported loop'};
  const rebound=bindStandaloneV3Session(newSheet,original);
  expect(rebound.present.base.acquired.input).toMatchObject({
   documentId:newSheet.id,revision:newSheet.id,region:{id:'standalone-fresh-sheet',name:'Imported loop'},
  });
  expect(rebound.present.cadEdits).toBe(original.present.cadEdits);
  expect(original.present.base.acquired.input.documentId).toBe(sheet.id);
 });
 it('exports only actual native objects to the legacy file without flattening engineering routes',()=>{
  const converted=convertStandaloneSelection(native(),[edit.pathId]);
  const session=dispatchEngineering(converted,{type:'add',route:{
   id:'engineering-only',kind:'centerline',sourceIds:[],curve:{kind:'line',line:{a:{x:20,y:42},b:{x:90,y:42}}},
  }});
  expect(editedModel(session.present).result.routes).toHaveLength(2);
  expect(exportStandaloneLegacyNativeFile(sheet,session)).toEqual(makeStandaloneCad(sheet,[edit]));
 });
});
