import { useState } from 'react';
import { RichTextEditorSurface } from '@/components/callout/RichTextEditorPanel';
import type { PlacedElement } from '@/core/callout/types';
import type { MacroStep } from '@/core/macro/types';

type RichStep=Extract<MacroStep,{op:'place_rich_textbox'}>;
export function WorkflowRichTextEditor({step,onChange}:{step:RichStep;onChange:(patch:Partial<MacroStep>)=>void}){
  const [open,setOpen]=useState(false);
  const element:PlacedElement={id:'workflow-draft',type:'rich-text',pageNumber:1,x:0,y:0,width:step.width,height:step.height??80,content:step.content,styles:step.styles,zIndex:0,locked:false};
  return <section className="space-y-2" aria-label="Rich text configuration">
    <button type="button" className="macro-builder-btn" onClick={()=>setOpen(v=>!v)}>{open?'Close text editor':'Edit formatted text'}</button>
    {!open&&<p className="text-xs">Open the formatting editor to edit the text, lists, links and inline formatting. The workflow retains the formatted content for later editing.</p>}
    {open&&<RichTextEditorSurface element={element} scale={1} inline onClose={()=>setOpen(false)}
      onPatch={patch=>onChange({...(patch.content!==undefined?{content:patch.content}:{}),...(patch.styles?{styles:patch.styles}:{})})}/>}
  </section>;
}
