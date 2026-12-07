import { describe,expect,it } from 'vitest';
import { defaultFindTagConfig,readFindTagRows,resolveFindTagMappings,resolveFindTagOcrOptions } from './workflowFindTag';
import {mergeWorkflowFindText,workflowOcrWordRect,WorkflowFindOcrCache} from './workflowOcrText';
import { findPsIsonoteReferencesInTextItems } from './psIsonoteRecipe';
import { rebuildWorkflowCallout } from './professional/workflowCalloutDraft';
import { buildVectorCalloutPlan } from './professional/vectorCalloutPlan';
describe('runtime Find and Tag',()=>{
  it('preserves distinct scanned occurrences while suppressing overlap with native text',()=>{
    const native={id:'native',text:'VALVE-12',x:20,y:30,width:60,height:10,fontSize:10};
    const items=mergeWorkflowFindText([native],[{...native,id:'same',x:21},{...native,id:'other',x:150}]);
    expect(items.map(i=>i.id)).toEqual(['native','other']);
    const mappings=resolveFindTagMappings({...defaultFindTagConfig(),rows:[{find:'VALVE-12',label:'',note:'Review'}]}).mappings;
    expect(findPsIsonoteReferencesInTextItems(items,mappings)).toHaveLength(2);
  });
  it('projects cropped and rotated word geometry from all corners',()=>{
    expect(workflowOcrWordRect({x:10,y:20,width:50,height:10},(x,y)=>[y-5,x+7])).toEqual({x:15,y:17,width:10,height:50});
  });
  it('uses configured OCR settings and never caches failed recognition',()=>{
    const config=resolveFindTagOcrOptions({scale:3,minimumConfidence:0.6,cachePages:1,retry:'low-quality-scan'});
    expect(config).toMatchObject({scale:3,minimumConfidence:0.6,cachePages:1,retry:'low-quality-scan'});
    const cache=new WorkflowFindOcrCache();const complete={items:[],warnings:[],complete:true,usedOcr:true};
    cache.set('failed',{...complete,complete:false},1);expect(cache.get('failed')).toBeUndefined();
    cache.set('a',complete,1);cache.set('b',complete,1);expect(cache.get('a')).toBeUndefined();expect(cache.get('b')).toBe(complete);
  });
  it('limits retained OCR text by estimated bytes, independently of page count',()=>{
    const cache=new WorkflowFindOcrCache();const result={items:[{id:'word',text:'A'.repeat(200),x:0,y:0,width:10,height:10,fontSize:10}],warnings:[],complete:true,usedOcr:true};
    cache.set('oversize',result,100,100);expect(cache.get('oversize')).toBeUndefined();
    cache.set('a',result,100,800);cache.set('b',result,100,800);expect(cache.get('a')).toBeUndefined();expect(cache.get('b')).toBe(result);
  });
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
