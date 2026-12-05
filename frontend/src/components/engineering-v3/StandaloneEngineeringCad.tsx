import {useState,useMemo,useEffect} from 'react';
import type {CadSheet} from '@/core/engineering-canvas/standaloneDocument';
import {captureDocumentMutationOwner} from '@/core/session/mutationOwner';
import {editsForCadPreview} from '@/core/cad-modeling/cadProjectEditsStore';
import type {CadEditBackend} from '@/core/engineering-canvas/cadEditBackend';
import type {SourceScenePreview} from '@/core/cad-modeling/sourceSceneStore';
import {SourceCadPreview} from '../cad/SourceCadPreview';
import {standaloneV3Session,convertStandaloneSelection} from '@/core/engineering-v3/standalone';
import {dispatchEngineering,editedModel,type EditSession} from '@/core/engineering-v3/editing';
import {projectUnifiedCad} from '@/core/engineering-v3/unifiedCad';
import {engineeringSessions} from '@/core/engineering-v3/sharedProject';
import {sessionDocument} from '@/core/engineering-v3/projectArchive';
import {loadProject,persistProject} from '@/core/engineering-v3/projectPersistence';
import {deriveQuantities,quantitiesCsv} from '@/core/engineering-v3/quantities';
import {exportStandaloneLegacyNativeFile,saveStandaloneV3File} from '@/core/engineering-v3/standaloneFile';
import {currentStandaloneV3,publishStandaloneV3,standaloneV3FileName,standaloneV3Key,stepStandaloneV3,useStandaloneV3History} from '@/core/engineering-v3/standaloneLive';
import {downloadBlob} from '@/core/document/download';

const btn='rounded border px-2 py-1';

export default function StandaloneEngineeringCad({sheet}:{sheet:CadSheet}){
 const [owner]=useState(captureDocumentMutationOwner);
 const [initial]=useState(()=>standaloneV3Session(sheet,editsForCadPreview(owner)));
 const session=useStandaloneV3History()??initial;
 const [selection,setSelection]=useState<readonly string[]>([]),[notice,setNotice]=useState('');
 const [showMto,setShowMto]=useState(false);
 const preview=useMemo<SourceScenePreview>(()=>({id:sheet.id,owner,scene:{pageNumber:1,width:sheet.width,height:sheet.height,region:{x:0,y:0,width:sheet.width,height:sheet.height},paths:[],outside:0,imageOps:0,clipOps:0,layers:[]},reference:new ImageData(1,1),verifiedPathHashes:new Map(),withheldEdits:0,standalone:sheet}),[sheet,owner]);
 useEffect(()=>{
  if(currentStandaloneV3(sheet)||typeof indexedDB==='undefined')return;
  let live=true;
  void loadProject(sheet.id).then(archive=>{
    if(!live||!archive||currentStandaloneV3(sheet))return;
    const saved=archive.regions.find(row=>row.key===standaloneV3Key(sheet));
    if(saved)publishStandaloneV3(sheet,sessionDocument(saved.document));
  }).catch(()=>{if(live)setNotice('Local recovery unavailable. ZIP export remains available.');});
  return()=>{live=false;};
 },[sheet]);
 function commit(next:EditSession){
  publishStandaloneV3(sheet,next);
  if(typeof indexedDB!=='undefined')void persistProject(sheet.id,engineeringSessions(sheet.id)).catch(()=>setNotice('Local save unavailable. Save the drawing ZIP.'));
 }
 const current=()=>currentStandaloneV3(sheet)??session;
 const projection=projectUnifiedCad(session.present);
 const backend:CadEditBackend={edits:projection.edits,getEdits:()=>projectUnifiedCad(current().present).edits,execute:(commands,intent)=>commit(dispatchEngineering(current(),{type:'native-transaction',commands,intent})),step:direction=>stepStandaloneV3(sheet,direction),isProjectedRoute:id=>projection.bindings.has(id),canUndo:session.past.length>0,canRedo:session.future.length>0,onSelection:setSelection};
 const quantities=useMemo(()=>showMto?deriveQuantities(editedModel(session.present)):undefined,[session,showMto]);
 async function save(){
  try{downloadBlob(await saveStandaloneV3File(sheet,current()),standaloneV3FileName(sheet));setNotice('Canvas V3 drawing saved.');}
  catch(e){setNotice(String(e));}
 }
 function exportNative(){
  try {
   const payload=exportStandaloneLegacyNativeFile(sheet,current());
   downloadBlob(new Blob([JSON.stringify(payload)],{type:'application/json'}),standaloneV3FileName(sheet).replace(/\.v3\.zip$/,'.pdfhub.cad.json'));
   setNotice('Native geometry exported. Save the drawing ZIP to keep engineering routes and settings.');
  } catch(e){setNotice(String(e));}
 }
 return <section className="flex min-h-0 flex-1 flex-col" aria-label="Standalone Engineering V3">
 <header className="flex flex-wrap items-center gap-2 border-b p-2 text-xs">
 <div><strong>{sheet.title}</strong> · Canvas V3 · {(sheet.width*25.4/72).toFixed(1)} × {(sheet.height*25.4/72).toFixed(1)} mm · 1:{sheet.calibration.scaleRatio} · {sheet.calibration.unit}</div>
 <button className={btn} onClick={()=>void save()}>Save CAD drawing</button>
 <button className={btn} onClick={exportNative} title="Export native entities only as compatible JSON">Export native CAD JSON</button>
 <button className={btn} onClick={()=>{try{commit(convertStandaloneSelection(current(),selection));setNotice('Selected native paths copied as engineering routes.');}catch(e){setNotice(String(e));}}}>Convert selected CAD to engineering routes</button>
 <button className={btn} onClick={()=>setShowMto(v=>!v)}>MTO</button>{notice&&<span role="status">{notice}</span>}</header>
 {quantities&&<div className="border-b p-2 text-xs">{quantities.items.length} components · {quantities.knownPipeLengthMm.toFixed(1)} mm known pipe length · {quantities.projectedPipeLengthMm.toFixed(1)} mm projected <button className={btn} onClick={()=>downloadBlob(new Blob([quantitiesCsv(quantities)],{type:'text/csv'}),'engineering-mto.csv')}>Export CSV</button></div>}
 <SourceCadPreview preview={preview} editBackend={backend}/></section>;
}
