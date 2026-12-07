import type {MacroRecipe} from '@/core/macro/types';
import {workflowVariableEntries} from '@/core/macro/runtimeVariables';
export function WorkflowRuntimeVariables({recipe,values,onChange,disabled=false}:{recipe:MacroRecipe;values:Record<string,string>;onChange:(key:string,value:string)=>void;disabled?:boolean}){
  const entries=workflowVariableEntries(recipe);
  if(!entries.length)return null;
  return <fieldset disabled={disabled} className="space-y-2 border rounded p-2"><legend className="text-xs font-semibold">Workflow variables</legend>
    <p className="text-xs">Values apply to this run; saved defaults remain unchanged.</p>
    {entries.map(([key,value])=><label key={key} className="block text-xs">{key}<input className="w-full border rounded bg-transparent px-1 py-1" value={Object.prototype.hasOwnProperty.call(values,key)?values[key]:value} onChange={e=>onChange(key,e.currentTarget.value)}/></label>)}
  </fieldset>;
}
