import {test,expect} from '@playwright/test';
import type {EditSession} from '../src/core/engineering-v3/editing';
type CanvasTestState={p:typeof import('../src/core/engineering-v3/projectPersistence');key:string;session:EditSession;docId:string};

test('Canvas region writes retain concurrent same-key alternatives across tabs',async({context,page,baseURL})=>{
  const second=await context.newPage();
  await Promise.all([page.goto(baseURL!),second.goto(baseURL!)]);
  const docId='ir-region-'+Date.now()+'-'+Math.random();
  const make=async({docId,label,load}:{docId:string;label:string;load:boolean})=>{
    const module=(name:string)=>import(new URL('src/core/engineering-v3/'+name+'.ts',document.baseURI).href);
    const [p,a,e,c]=await Promise.all([module('projectPersistence'),module('projectArchive'),module('editing'),module('contracts')]);
    const acquired={input:{documentId:docId,revision:'r1',region:{id:'a',name:'A',pageNumber:1,view:'plan',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:50,height:50}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
    const result={acquired,profile:c.profileForRegion(acquired.input.region),routes:[],remainingPathIds:[],notes:[label]};
    const key=a.regionStorageKey(result),session=e.createEditSession(result);
    const prior=load?await p.loadProject(docId):undefined;
    if(prior)p.inheritEngineeringRegionPersistence(docId,key,prior.regions[0].document,session.present);
    (window as unknown as {irCanvas:unknown}).irCanvas={p,key,session,docId};
  };
  const save=async()=>{
    const {p,key,session,docId}=(window as unknown as {irCanvas:CanvasTestState}).irCanvas;
    const result=await p.persistProject(docId,new Map([[key,session]]));return result.alternatives?'alternate retained':'saved';
  };
  await page.evaluate(make,{docId,label:'original',load:false});
  expect(await page.evaluate(save)).toBe('saved');
  await Promise.all([page.evaluate(make,{docId,label:'first tab',load:true}),second.evaluate(make,{docId,label:'second tab',load:true})]);
  expect(await page.evaluate(save)).toBe('saved');
  expect(await second.evaluate(save)).toBe('alternate retained');
  const outcome=await page.evaluate(async()=>{
    const {p,docId}=(window as unknown as {irCanvas:CanvasTestState}).irCanvas;
    const canonical=await p.loadProject(docId);
    const count=await p.countEngineeringRegionConflicts(docId);
    const zip=await p.exportEngineeringRegionConflicts(docId);
    return {notes:canonical?.regions[0]?.document.base.notes,count,zipBytes:zip.size};
  });
  expect(outcome.notes).toEqual(['first tab']);
  expect(outcome.count).toBe(1);
  expect(outcome.zipBytes).toBeGreaterThan(0);
});
