import type {MacroStep} from '../types';
export const OUTPUT_PREFIX='workflow-output:';
export function outputReference(key:string):string{return OUTPUT_PREFIX+key.trim();}
export function isOutputReference(id:string):boolean{return id.startsWith(OUTPUT_PREFIX);}
export function outputAlias(step:MacroStep):string|undefined{
  return (step.op==='extract_pages'||step.op==='split_pages')&&step.outputKey?.trim()?outputReference(step.outputKey):undefined;
}
export function availableOutputKeys(steps:MacroStep[]):string[]{
  const keys=new Set<string>();
  function visit(list:MacroStep[]){
    for(const step of list){
      if(step.enabled===false)continue;
      const alias=outputAlias(step);if(alias)keys.add(alias);
      if(step.op==='conditional'){visit(step.then??[]);visit(step.else??[]);}
    }
  }
  visit(steps);return [...keys];
}
