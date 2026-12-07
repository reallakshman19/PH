import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {useSessionStore} from '@/core/session/store';
import {executeMacroRecipe} from '@/core/macro/executor';
import {PdfEditAdapter} from '@/adapters/pdf-edit/PdfEditAdapter';
import type {MacroRecipe} from '@/core/macro/types';
import type {MacroStepPath} from '@/core/macro/builder/recipeBuilderState';
import type {WorkflowDonor} from './WorkflowDonorEditor';
interface PreviewSource {bytes:Uint8Array|null;pageCount:number;selectedPages:number[];currentPage:number;intermediate:boolean}
const SourceContext=createContext<PreviewSource|undefined>(undefined);
export function useWorkflowPreviewSource():PreviewSource{
  const source=useContext(SourceContext);
  const bytes=useSessionStore(s=>s.workingBytes);
  const pageCount=useSessionStore(s=>s.pageCount);
  const selectedPages=useSessionStore(s=>s.selectedPages);
  const currentPage=useSessionStore(s=>s.viewState.currentPage);
  return source??{bytes:bytes??null,pageCount,selectedPages,currentPage:currentPage??1,intermediate:false};
}
interface PreviewSnapshot {source:PreviewSource;input:Uint8Array;signature:string;donors:Record<string,WorkflowDonor>;message:string}
/** Optional real execution of the preceding top-level steps without publication. */
export function WorkflowPreviewSource({recipe,path,donors,children}:{recipe:MacroRecipe;path:MacroStepPath|null;donors:Record<string,WorkflowDonor>;children:ReactNode}){
  const live=useWorkflowPreviewSource();
  const fileName=useSessionStore(s=>s.fileName);
  const documentKey=useSessionStore(s=>s.documentKey);
  const [snapshot,setSnapshot]=useState<PreviewSnapshot>();
  const [running,setRunning]=useState(false);
  const [message,setMessage]=useState('');
  const controller=useRef<AbortController|null>(null);
  const prefix=path?.branch==='root'?recipe.steps.slice(0,path.index):[];
  const signature=JSON.stringify({steps:prefix,vars:recipe.runtimeVariables,documentKey,fileName,selected:live.selectedPages,current:live.currentPage,pageCount:live.pageCount,root:path?.branch==='root'});
  const active=snapshot&&snapshot.input===live.bytes&&snapshot.signature===signature&&snapshot.donors===donors?snapshot:undefined;
  useEffect(()=>()=>controller.current?.abort('Preview closed'),[]);
  async function prepare(){
    if(!live.bytes||!prefix.length||!fileName)return;
    const input=live.bytes;
    controller.current?.abort('Preview replaced');
    const abort=new AbortController();controller.current=abort;setRunning(true);setMessage('');
    try{
      const result=await executeMacroRecipe({...recipe,steps:prefix,dryRun:false},{workingBytes:input,pageCount:live.pageCount,selectedPages:[...live.selectedPages],currentPage:live.currentPage,fileName,donorFiles:Object.fromEntries(Object.entries(donors).map(([id,asset])=>[id,asset.bytes])),options:{abortSignal:abort.signal}});
      if(abort.signal.aborted)return;
      if(!result.success){setMessage('Intermediate preview unavailable; original PDF remains available. '+(result.logs.at(-1)??''));return;}
      const pageCount=await PdfEditAdapter.countPages(result.finalBytes);
      if(abort.signal.aborted)return;
      setSnapshot({input,signature,donors,source:{bytes:result.finalBytes,pageCount,selectedPages:result.selectedPages,currentPage:result.currentPage??1,intermediate:true},message:result.outcome==='completed'?'Preview reflects earlier steps.':'Preview reflects completed earlier steps, with warnings: '+result.logs.slice(-3).join(' ')});
    }catch(error){if(!abort.signal.aborted)setMessage(String(error));}
    finally{if(controller.current===abort){controller.current=null;setRunning(false);}}
  }
  return <SourceContext.Provider value={active?.source}>
    {prefix.length>0&&<section className="border rounded p-2 space-y-1 text-xs" aria-label="Intermediate workflow PDF">
      <button type="button" className="macro-builder-btn" disabled={running||!live.bytes} onClick={()=>void prepare()}>{running?'Preparing preview…':'Preview PDF after previous steps'}</button>
      {running&&<button type="button" onClick={()=>controller.current?.abort('Preview cancelled')}>Cancel preview</button>}
      {active&&<button type="button" onClick={()=>setSnapshot(undefined)}>Use open original</button>}
      {active?<p role="status">{active.message}</p>:<p>Using the open original. Preview is optional; changes to earlier steps or inputs invalidate it.</p>}
      {message&&<p role="status">{message}</p>}
    </section>}
    {children}
  </SourceContext.Provider>;
}
