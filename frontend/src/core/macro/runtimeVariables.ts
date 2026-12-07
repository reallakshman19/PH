import type {MacroRecipe} from './types';
export function workflowVariableEntries(recipe:MacroRecipe):[string,string][]{
  return Object.entries(recipe.runtimeVariables??{}).filter(([key,value])=>/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)&&!['__proto__','constructor','prototype'].includes(key)&&typeof value==='string');
}
/** Copy only declared inputs. Runtime values do not mutate the saved recipe. */
export function withRuntimeVariables(recipe:MacroRecipe,overrides:Record<string,string>):MacroRecipe{
  const entries=workflowVariableEntries(recipe);
  if(!entries.length)return recipe;
  return {...recipe,runtimeVariables:Object.fromEntries(entries.map(([key,value])=>[key,Object.prototype.hasOwnProperty.call(overrides,key)?overrides[key]:value]))};
}
