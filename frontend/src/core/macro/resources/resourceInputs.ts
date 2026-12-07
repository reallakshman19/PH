import {isOutputReference} from './outputBindings';
import type { MacroRecipe, MacroStep } from '../types';
import { workflowResourceLabel } from './workflowAssets';
export type WorkflowInputKind='pdf'|'image'|'csv';
export interface WorkflowInput {id:string;name:string;kind:WorkflowInputKind;uses:number;conflictingKinds:boolean}
export function describeWorkflowInputs(recipe:MacroRecipe,includeDisabled=false):WorkflowInput[]{
  const inputs=new Map<string,WorkflowInput>();
  function add(id:unknown,kind:WorkflowInputKind){
    if(typeof id!=='string'||!id.trim()||isOutputReference(id))return;
    const old=inputs.get(id);
    if(old){old.uses++;old.conflictingKinds ||= old.kind!==kind;return;}
    inputs.set(id,{id,name:workflowResourceLabel(id),kind,uses:1,conflictingKinds:false});
  }
  function visit(steps:MacroStep[]){
    for(const step of steps){
      if(!includeDisabled&&step.enabled===false)continue;
      if(step.op==='conditional'){visit(step.then??[]);visit(step.else??[]);}
      else if(step.op==='merge_files')for(const id of step.donorFileIds??[])add(id,'pdf');
      else if(step.op==='insert_pdf'||step.op==='replace_page')add(step.donorFileId,'pdf');
      else if(step.op==='insert_image'||step.op==='adjust_image'||step.op==='add_image_header_page')add(step.donorFileId,'image');
      else if(step.op==='place_isonote_batch'&&step.findTag?.source==='resource')add(step.findTag.resourceId,'csv');
    }
  }
  visit(recipe.steps);return [...inputs.values()];
}
