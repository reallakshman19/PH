import { describe,expect,it } from 'vitest';
import { defaultFindTagConfig,readFindTagRows,resolveFindTagMappings } from './workflowFindTag';
import { findPsIsonoteReferencesInTextItems } from './psIsonoteRecipe';
import { rebuildWorkflowCallout } from './professional/workflowCalloutDraft';
import { buildVectorCalloutPlan } from './professional/vectorCalloutPlan';
describe('runtime Find and Tag',()=>{
  it('maps arbitrary columns and retains valid rows when another row is incomplete',()=>{
    const config={...defaultFindTagConfig(),findColumn:2,labelColumn:undefined,noteColumn:0};
    const rows=readFindTagRows('Callout,Other,Find\n"Check, verify",x,VALVE-12\n,x,BAD',config);
    const result=resolveFindTagMappings({...config,rows});
    expect(result.mappings).toMatchObject([{psNo:'VALVE-12',literalFind:true,isonote:'Check, verify'}]);
    expect(result.warnings).toHaveLength(1);
  });
  it('reads a new runtime mapping file rather than cached positions',()=>{
    const config={...defaultFindTagConfig(),source:'resource' as const,resourceId:'mapping'};
    const result=resolveFindTagMappings(config,{mapping:new TextEncoder().encode('Find,Label,Callout\nVALVE-12,,Review')});
    const refs=findPsIsonoteReferencesInTextItems([{id:'a',text:'VALVE-12',x:40,y:60,width:70,height:10,fontSize:10}],result.mappings,3);
    expect(refs).toHaveLength(1);expect(refs[0].pageNumber).toBe(3);
    expect(refs[0].rect.x).toBe(40);
  });
  it('rebuilds text and vector arrow after a manual edit',()=>{
    const model=buildVectorCalloutPlan('a','VALVE-12','Valve','Original','',{x:20,y:40},{x:100,y:80,width:160});
    const next=rebuildWorkflowCallout(model,{note:'Updated',targetPoint:{x:30,y:40},headStyle:'none'});
    expect(next.note).toBe('Updated');
    expect(next.primitives.some(p=>p.type==='arrow'&&p.headStyle==='none')).toBe(true);
    expect(next.targetPoint).toEqual({x:30,y:40});
  });
});
