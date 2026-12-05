import {useState,useMemo,useRef,useEffect} from 'react';
import type {CadSheet} from '@/core/engineering-canvas/standaloneDocument';
import {captureBlankReplacement,openStandaloneCad} from '@/core/document/newBlankDocument';
import {captureDocumentMutationOwner} from '@/core/session/mutationOwner';
import {editsForCadPreview} from '@/core/cad-modeling/cadProjectEditsStore';
import type {CadEditBackend} from '@/core/engineering-canvas/cadEditBackend';
import type {SourceScenePreview} from '@/core/cad-modeling/sourceSceneStore';
import {SourceCadPreview} from '../cad/SourceCadPreview';
import {standaloneV3Session,convertStandaloneSelection,migrateLegacyStandaloneCad} from '@/core/engineering-v3/standalone';
import {dispatchEngineering,undoEngineering,redoEngineering,editedModel,type EditSession} from '@/core/engineering-v3/editing';
import {projectUnifiedCad} from '@/core/engineering-v3/unifiedCad';
import {engineeringSessions} from '@/core/engineering-v3/sharedProject';
import {makeArchive,regionStorageKey,exportProjectZip,importProjectFile,sessionDocument} from '@/core/engineering-v3/projectArchive';
import {loadProject,persistProject,restoreSessions} from '@/core/engineering-v3/projectPersistence';
import {deriveQuantities,quantitiesCsv} from '@/core/engineering-v3/quantities';
import {downloadBlob} from '@/core/document/download';
const btn='rounded border px-2 py-1';
export default function StandaloneEngineeringCad({sheet,onBack}:{sheet:CadSheet;onBack:()=>void}){
 const owner=useMemo(()=>{const id=sheet.id;void id;return captureDocumentMutationOwner();},[sheet.id]);
 const [initial]=useState(()=>standaloneV3Session(sheet,editsForCadPreview(owner)));
 const key=regionStorageKey(initial.present.base),cache=engineeringSessions(sheet.id);
 const [session,setSession]=useState(()=>cache.get(key)??initial);
 const [selection,setSelection]=useState<readonly string[]>([]),[notice,setNotice]=useState('');
 const input=useRef<HTMLInputElement>(null);
 const [showMto,setShowMto]=useState(false);
 const preview=useMemo<SourceScenePreview>(()=>({id:sheet.id,owner,scene:{pageNumber:1,width:sheet.width,height:sheet.height,region:{x:0,y:0,width:sheet.width,height:sheet.height},paths:[],outside:0,imageOps:0,clipOps:0,layers:[]},reference:new ImageData(1,1),verifiedPathHashes:new Map(),withheldEdits:0,standalone:sheet}),[sheet,owner]);
 useEffect(()=>{
  let live=true;
  void loadProject(sheet.id).then(archive=>{if(!live||!archive)return;restoreSessions(archive,cache);const saved=cache.get(key);if(saved)setSession(old=>old===initial?saved:old);}).catch(()=>{if(live)setNotice('Local recovery unavailable. ZIP export remains available.');});
  return()=>{live=false;};
 },[sheet.id,cache,key,initial]);
 function commit(next:EditSession){cache.set(key,next);setSession(next);void persistProject(sheet.id,cache).catch(()=>setNotice('Local save unavailable. Save the V3 ZIP.'));}
 const current=()=>cache.get(key)??session;
 const projection=projectUnifiedCad(session.present);
 const backend:CadEditBackend={edits:projection.edits,getEdits:()=>projectUnifiedCad(current().present).edits,execute:(commands,intent)=>commit(dispatchEngineering(current(),{type:'native-transaction',commands,intent})),step:direction=>commit(direction==='undo'?undoEngineering(current()):redoEngineering(current())),canUndo:session.past.length>0,canRedo:session.future.length>0,onSelection:setSelection};
 const quantities=useMemo(()=>showMto?deriveQuantities(editedModel(session.present)):undefined,[session,showMto]);
 async function save(){try{cache.set(key,current());downloadBlob(await exportProjectZip(makeArchive(sheet.id,cache)),sheet.title+'.v3.zip');}catch(e){setNotice(String(e));}}
 async function open(file:File){try{if(file.name.toLowerCase().endsWith('.json')){const parsedJson=JSON.parse(await file.text()) as {format?:string};if(parsedJson?.format==='pdfhub-cad'){const migrated=migrateLegacyStandaloneCad(sheet,parsedJson);if(!migrated.compatible||!migrated.session){openStandaloneCad(migrated.parsed,captureBlankReplacement());setNotice('Opened legacy CAD drawing on its own sheet.');return;}const base={...migrated.session.present.base,acquired:{...migrated.session.present.base.acquired,input:initial.present.base.acquired.input}};commit(sessionDocument({...migrated.session.present,base}));setNotice(`Migrated ${migrated.parsed.entities.length} legacy CAD entities to Engineering V3.`);return;}}const {archive,notes}=await importProjectFile(file);const row=archive.regions.find(r=>r.document.base.acquired.input.region.rect.width===sheet.width&&r.document.base.acquired.input.region.rect.height===sheet.height&&r.document.base.acquired.input.region.id.startsWith('standalone-'));if(!row){setNotice('Open a standalone V3 drawing with matching sheet dimensions.');return;}
 const doc=row.document,base={...doc.base,acquired:{...doc.base.acquired,input:initial.present.base.acquired.input}};commit(sessionDocument({...doc,base}));setNotice(notes.join(' ')||'V3 drawing opened.');}catch(e){setNotice(String(e));}}
 return <section className="flex min-h-0 flex-1 flex-col" aria-label="Standalone Engineering V3">
 <header className="flex flex-wrap items-center gap-2 border-b p-2 text-xs"><strong>{sheet.title} · Engineering V3</strong>
 <button className={btn} onClick={onBack}>Legacy CAD</button><button className={btn} onClick={()=>void save()}>Save V3 drawing ZIP</button><button className={btn} onClick={()=>input.current?.click()}>Open V3 drawing</button><input ref={input} type="file" accept=".zip,.json" hidden onChange={e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value='';if(f)void open(f);}}/>
 <button className={btn} onClick={()=>{try{commit(convertStandaloneSelection(current(),selection));setNotice('Selected native paths copied as engineering routes.');}catch(e){setNotice(String(e));}}}>Convert selected CAD to engineering routes</button>
 <button className={btn} onClick={()=>setShowMto(v=>!v)}>MTO</button>{notice&&<span role="status">{notice}</span>}</header>
 {quantities&&<div className="border-b p-2 text-xs">{quantities.items.length} components · {quantities.knownPipeLengthMm.toFixed(1)} mm known pipe length · {quantities.projectedPipeLengthMm.toFixed(1)} mm projected <button className={btn} onClick={()=>downloadBlob(new Blob([quantitiesCsv(quantities)],{type:'text/csv'}),'engineering-mto.csv')}>Export CSV</button></div>}
 <SourceCadPreview preview={preview} editBackend={backend}/></section>;
}
