import {useEffect,useState} from 'react';
import type {PDFPageProxy} from 'pdfjs-dist';
import type {DocumentMutationOwner} from '@/core/session/mutationOwner';
import type {SourceRegion} from '@/core/engineering-workspace/sourceRegions';
import type {CadEditBackend} from '@/core/engineering-canvas/cadEditBackend';
import type {SourceScenePreview} from '@/core/cad-modeling/sourceSceneStore';
import {prepareEngineeringNativeCadPreview,readEngineeringNativeCadPreview} from '@/adapters/pdf-renderer/openSourceCadPreview';
import {SourceCadPreview} from '../cad/SourceCadPreview';

export default function V3NativeCad({page,owner,region,reference,backend,nativeEntry,cameraKey,onLocateSourcePath,startEditing=false}:{page:PDFPageProxy;owner:DocumentMutationOwner;region:SourceRegion;reference:ImageData;backend:CadEditBackend;nativeEntry?:SourceScenePreview;cameraKey?:object;startEditing?:boolean;onLocateSourcePath?:(preview:SourceScenePreview,pathId:string)=>void}){
  const [preview,setPreview]=useState<SourceScenePreview|null>(null),[notice,setNotice]=useState(''),[attempt,setAttempt]=useState(0);
  const [sourceEntries]=useState(()=>backend.getEdits().filter(e=>!e.native));
  useEffect(()=>{
    const ctl=new AbortController();
    const pending=nativeEntry
      ?prepareEngineeringNativeCadPreview(nativeEntry,region,ctl.signal,sourceEntries)
      :readEngineeringNativeCadPreview(page,owner,region,reference,ctl.signal,sourceEntries);
    void pending.then(result=>{
      if(!ctl.signal.aborted){setPreview(result);setNotice(result?'':'Source CAD preview is not available for this revision.');}
    }).catch(e=>{if(!ctl.signal.aborted)setNotice(String(e));});
    return()=>ctl.abort();
  },[page,owner,region,reference,attempt,sourceEntries,nativeEntry]);
  return <section className="v3-native-cad relative flex min-h-[540px] flex-1 flex-col" aria-label="V3 native CAD tools">
    <p className="native-cad-intro p-1">Native drafting and engineering routes share the same V3 project and history. Select a reconstructed route here to edit it with the native CAD tools.</p>
    {preview?<SourceCadPreview preview={preview} cameraKey={cameraKey} startEditing={startEditing} editBackend={backend} onLocateSourcePath={onLocateSourcePath}/>:<div role="status">{notice||'Loading native CAD tools…'}{notice&&<button type="button" className="rounded border px-2 py-1" onClick={()=>{setNotice('');setPreview(null);setAttempt(v=>v+1);}}>Retry</button>}</div>}
  </section>;
}
