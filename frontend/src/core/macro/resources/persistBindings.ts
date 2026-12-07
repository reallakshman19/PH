import type {MacroRecipe,MacroStep} from '../types';
import {describeWorkflowInputs} from './resourceInputs';
import {persistWorkflowAsset,type WorkflowAssetRepository} from './workflowAssets';

export interface BoundWorkflowResource {name:string;bytes:Uint8Array;pageCount:number}
/** Rebind only resource fields, never arbitrary strings or user content.
 * Preserve merge ranges, conditional branches and unrelated missing inputs. */
export function replaceWorkflowResourceReferences(recipe:MacroRecipe,replacements:ReadonlyMap<string,string>):MacroRecipe{
  const ref=(id:string)=>replacements.get(id)??id;
  function stepWithBindings(step:MacroStep):MacroStep{
    if(step.op==='conditional')return {...step,then:step.then.map(stepWithBindings),...(step.else?{else:step.else.map(stepWithBindings)}:{})};
    if(step.op==='merge_files')return {...step,donorFileIds:step.donorFileIds.map(ref),...(step.donorPageRanges?{donorPageRanges:Object.fromEntries(Object.entries(step.donorPageRanges).map(([id,range])=>[ref(id),range]))}:{})};
    if(step.op==='place_isonote_batch'&&step.findTag?.source==='resource'&&step.findTag.resourceId)return {...step,findTag:{...step.findTag,resourceId:ref(step.findTag.resourceId)}};
    if('donorFileId'in step&&step.donorFileId)return {...step,donorFileId:ref(step.donorFileId)};
    return step;
  }
  return {...recipe,steps:recipe.steps.map(stepWithBindings)};
}
export async function persistBoundWorkflowResources(recipe:MacroRecipe,bindings:Record<string,BoundWorkflowResource>,repo?:WorkflowAssetRepository){
  const replacements=new Map<string,string>();
  const warnings:string[]=[];
  for(const input of describeWorkflowInputs(recipe,true)){
    const file=Object.prototype.hasOwnProperty.call(bindings,input.id)?bindings[input.id]:undefined;
    if(!file)continue;
    if(input.conflictingKinds){warnings.push(input.name+': resource type conflict; session binding retained.');continue;}
    try{
      const id=await persistWorkflowAsset({name:file.name,kind:input.kind,bytes:file.bytes,...(input.kind==='pdf'?{pageCount:file.pageCount}:{})},repo);
      replacements.set(input.id,id);
    }catch(error){warnings.push(input.name+': storage unavailable; session binding retained. '+String(error));}
  }
  const next=Object.assign(Object.create(null) as Record<string,BoundWorkflowResource>,bindings);
  for(const [oldId,newId] of replacements){next[newId]=next[oldId];delete next[oldId];}
  return {recipe:replaceWorkflowResourceReferences(recipe,replacements),bindings:next,saved:replacements.size,warnings};
}
