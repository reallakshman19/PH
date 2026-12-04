import {useEffect,useState} from 'react';
import type {PDFPageProxy} from 'pdfjs-dist';
import type {DocumentMutationOwner} from '@/core/session/mutationOwner';
import type {SourceRegion} from '@/core/engineering-workspace/sourceRegions';
import type {SourceScenePreview} from '@/core/cad-modeling/sourceSceneStore';
import {readEngineeringNativeCadPreview} from '@/adapters/pdf-renderer/openSourceCadPreview';
import {SourceCadPreview} from '../cad/SourceCadPreview';

export default function V3NativeCad({page,owner,region,reference}:{page:PDFPageProxy;owner:DocumentMutationOwner;region:SourceRegion;reference:ImageData}){
  const [preview,setPreview]=useState<SourceScenePreview|null>(null),[notice,setNotice]=useState(''),[attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const ctl=new AbortController();
    void readEngineeringNativeCadPreview(page,owner,region,reference,ctl.signal).then(result=>{
      if(!ctl.signal.aborted){setPreview(result);setNotice(result?'':'Source CAD preview is not available for this revision.');}
    }).catch(e=>{if(!ctl.signal.aborted)setNotice(String(e));});
    return()=>ctl.abort();
  },[page,owner,region,reference,attempt]);
  return <section className="relative flex min-h-[540px] flex-1 flex-col" aria-label="V3 native CAD tools">
    <p className="p-1">Native drawing tools use the existing CAD project edits. Engineering routes are edited in the Engineering tab. Keep both with their respective project saves.</p>
    {preview?<SourceCadPreview preview={preview}/>:<div role="status">{notice||'Loading native CAD tools…'}{notice&&<button type="button" className="rounded border px-2 py-1" onClick={()=>{setNotice('');setPreview(null);setAttempt(v=>v+1);}}>Retry</button>}</div>}
  </section>;
}
