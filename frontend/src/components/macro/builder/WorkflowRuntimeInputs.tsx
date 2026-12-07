import { useEffect,useState } from 'react';
import type { MacroRecipe } from '@/core/macro/types';
import { describeWorkflowInputs,type WorkflowInput } from '@/core/macro/resources/resourceInputs';
import { assetKey,loadWorkflowAsset } from '@/core/macro/resources/workflowAssets';
import { detectWorkflowImageMime } from '@/core/macro/resources/imageSource';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import type { WorkflowDonor } from './WorkflowDonorEditor';
const accepts={pdf:'.pdf,application/pdf',image:'.png,.jpg,.jpeg,image/png,image/jpeg',csv:'.csv,.tsv,.txt,text/csv,text/plain'};
export function WorkflowRuntimeInputs({recipe,files,onBind,disabled=false}:{recipe:MacroRecipe;files:Record<string,Uint8Array>;onBind:(id:string,file:WorkflowDonor|undefined)=>void;disabled?:boolean}){
  const inputs=describeWorkflowInputs(recipe);
  const signature=JSON.stringify(inputs.map(input=>input.id));
  const [saved,setSaved]=useState<Record<string,boolean>>({});
  const [messages,setMessages]=useState<Record<string,string>>({});
  useEffect(()=>{
    let active=true;
    void Promise.all((JSON.parse(signature) as string[]).filter(id=>assetKey(id)).map(async id=>{
      try{return [id,!!await loadWorkflowAsset(id)] as const;}catch{return [id,false] as const;}
    })).then(items=>{if(active)setSaved(Object.fromEntries(items));});
    return()=>{active=false;};
  },[signature]);
  async function bind(input:WorkflowInput,file:File){
    try{
      const bytes=new Uint8Array(await file.arrayBuffer());
      let pageCount=0;
      if(input.kind==='pdf')pageCount=await PdfEditAdapter.countPages(bytes);
      if(input.kind==='image'&&!detectWorkflowImageMime(bytes))throw Error('Choose a PNG or JPEG image.');
      if(input.kind==='csv'&&!new TextDecoder().decode(bytes).trim())throw Error('Mapping file is empty.');
      onBind(input.id,{name:file.name,bytes,pageCount});
      setMessages(previous=>({...previous,[input.id]:file.name+' · runtime override'}));
    }catch(error){setMessages(previous=>({...previous,[input.id]:String(error)}));}
  }
  if(!inputs.length)return null;
  return <section aria-label="Workflow runtime inputs" className="space-y-2 border rounded p-2">
    <h3 className="text-xs font-semibold">Workflow input files</h3>
    <p className="text-xs">Choose files once per run. Overrides take precedence over saved resources. Missing inputs are reported during execution; independent steps continue.</p>
    <table className="w-full text-xs"><thead><tr><th scope="col">Input</th><th scope="col">Binding</th><th scope="col">Choose file</th></tr></thead>
      <tbody>{inputs.map(input=><tr key={input.id}>
        <td className="p-1 break-all">{input.name}<div>{input.kind.toUpperCase()} · {input.uses} use(s)</div></td>
        <td className="p-1">{files[input.id]?'Runtime':saved[input.id]?'Saved':'Not bound'}{input.conflictingKinds&&<div role="status">Conflicting resource types</div>}</td>
        <td className="p-1"><input type="file" disabled={disabled} accept={accepts[input.kind]} aria-label={'Bind '+input.name} onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)void bind(input,file);}}/>
          {files[input.id]&&<button type="button" disabled={disabled} onClick={()=>{onBind(input.id,undefined);setMessages(p=>({...p,[input.id]:''}));}}>Clear override</button>}
          {messages[input.id]&&<div role="status">{messages[input.id]}</div>}
        </td>
      </tr>)}</tbody>
    </table>
  </section>;
}
