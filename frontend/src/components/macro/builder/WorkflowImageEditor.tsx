import { useEffect, useState } from 'react';
import { assetKey, loadWorkflowAsset, persistWorkflowAsset, workflowResourceLabel } from '@/core/macro/resources/workflowAssets';
import { detectWorkflowImageMime } from '@/core/macro/resources/imageSource';
import type { MacroStep } from '@/core/macro/types';
import type { WorkflowDonor } from './WorkflowDonorEditor';

type ImageStep=Extract<MacroStep,{op:'insert_image'|'adjust_image'|'add_image_header_page'}>;
export function WorkflowImageEditor({step,donors,onBind,onChange}:{step:ImageStep;donors:Record<string,WorkflowDonor>;onBind:(items:Record<string,WorkflowDonor>)=>void;onChange:(patch:Partial<MacroStep>)=>void}) {
  const [remember,setRemember]=useState(false);
  const [message,setMessage]=useState('');
  const [preview,setPreview]=useState('');
  const id=step.donorFileId;
  const local=id?donors[id]?.bytes:undefined;
  useEffect(()=>{
    let live=true;let url:string|undefined;
    void (async()=>{
      await Promise.resolve();
      if(!live)return;
      setPreview('');
      try {
        const bytes=local??(id&&assetKey(id)?(await loadWorkflowAsset(id))?.bytes:undefined);
        if(!live||!bytes)return;
        const mime=detectWorkflowImageMime(bytes);
        if(mime){url=URL.createObjectURL(new Blob([Uint8Array.from(bytes).buffer],{type:mime}));setPreview(url);}
      }catch{ /* Rebinding remains available. */ }
    })();
    return()=>{live=false;if(url)URL.revokeObjectURL(url);};
  },[local,id]);
  async function choose(file:File) {
    try {
      const bytes=new Uint8Array(await file.arrayBuffer());
      if(!detectWorkflowImageMime(bytes))throw new Error('Choose a PNG or JPEG image.');
      let ref=file.name+' ('+crypto.randomUUID().slice(0,8)+')';
      setMessage('');
      if(remember)try{ref=await persistWorkflowAsset({name:file.name,kind:'image',bytes});}catch(error){setMessage('Image remains available this session. Storage warning: '+String(error));}
      onBind({[ref]:{name:file.name,bytes,pageCount:0}});
      onChange(step.op==='add_image_header_page'?{donorFileId:ref,imageSrc:undefined}:{donorFileId:ref,base64Image:undefined});
    }catch(error){setMessage(String(error));}
  }
  return <section aria-label="Image resource" className="space-y-2">
    <label className="block text-xs">Image file (PNG or JPEG)<input type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" aria-label="Choose image file" onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)void choose(file);}}/></label>
    <label className="flex gap-2 text-xs"><input type="checkbox" checked={remember} onChange={e=>setRemember(e.currentTarget.checked)}/>Keep image in browser storage</label>
    <div className="text-xs">{id?workflowResourceLabel(id):(step.op==='add_image_header_page'?step.imageSrc:step.base64Image)?'Existing embedded image (legacy workflow)':'No image selected'}</div>
    {preview&&<img src={preview} alt="Selected workflow image" className="max-h-32 max-w-full object-contain"/>}
    <button type="button" className="macro-builder-btn" onClick={()=>onChange(step.op==='add_image_header_page'?{donorFileId:undefined,imageSrc:undefined}:{donorFileId:undefined,base64Image:undefined})}>Clear image</button>
    {message&&<p role="status" className="text-xs text-amber-700">{message}</p>}
  </section>;
}
