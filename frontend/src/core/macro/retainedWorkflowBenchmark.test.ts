// @vitest-environment node
import {describe,it,expect} from 'vitest';
import {readFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {PDFDocument} from 'pdf-lib';
import {executeMacroRecipe} from './executor';
import type {MacroRecipe} from './types';

/** Retained repository PDFs, not simulated adapter results. Timings are
 * observations only: slower hardware must not block saving usable outputs. */
describe('A22 retained PDF workflow regression and timing',()=>{
  const fixtures=[
    {name:'F05-benchmark-100p.pdf',url:new URL('../../../e2e/fixtures/F05-benchmark-100p.pdf',import.meta.url),expected:100},
    {name:'F06-benchmark-500p.pdf',url:new URL('../../../e2e/fixtures/F06-benchmark-500p.pdf',import.meta.url),expected:500},
    {name:'bm2_benchmark_annotated.pdf',url:new URL('../../../../bm2_benchmark_annotated.pdf',import.meta.url),expected:undefined},
  ];
  for(const fixture of fixtures){
    it('processes '+fixture.name+' through real native mutation and extraction',async()=>{
      const source=new Uint8Array(await readFile(fixture.url));
      const original=await PDFDocument.load(source);
      const count=original.getPageCount();
      if(fixture.expected!==undefined)expect(count).toBe(fixture.expected);
      expect(count).toBeGreaterThan(0);
      const selected=[...new Set([1,Math.max(1,Math.ceil(count/2)),count])];
      const recipe:MacroRecipe={id:'a22-retained',name:'Retained PDF benchmark',pdfMutationMode:'main',steps:[
        {op:'rotate_pages',selector:{mode:'list',pages:selected},degrees:90},
        {op:'extract_pages',selector:{mode:'list',pages:selected},outputName:'selected.pdf'},
        {op:'duplicate_pages',selector:{mode:'list',pages:[1]}},
      ]};
      const samples:Array<{mode:string;totalMs:number;cpuUserMs:number;cpuSystemMs:number;rssBefore:number;rssAfter:number;heapUsedBefore:number;heapUsedAfter:number;arrayBuffersBefore:number;arrayBuffersAfter:number;outputBytes:number}>=[];
      // Same fixture and identical recipe. Alternate execution order across
      // samples; the legacy mode is a within-candidate comparator, not Main.
      for(const mode of ['legacy','main','main','legacy'] as const){
      const steps:{op:string;ms:number}[]=[];
      const start=performance.now();let prior=start;
      const cpuBefore=process.cpuUsage(),memoryBefore=process.memoryUsage();
      const result=await executeMacroRecipe({...recipe,pdfMutationMode:mode},{workingBytes:source,pageCount:count,selectedPages:[],fileName:fixture.name,options:{resourceLimits:{maxExecutionMs:180_000}}},progress=>{
        const now=performance.now();if(steps.length)steps[steps.length-1].ms=now-prior;
        steps.push({op:progress.currentOp,ms:0});prior=now;
      });
      const end=performance.now();if(steps.length)steps[steps.length-1].ms=end-prior;
      const cpu=process.cpuUsage(cpuBefore),memoryAfter=process.memoryUsage();
      expect(result.success,result.logs.join(' ')).toBe(true);
      expect(result.stepResults.every(step=>step.status==='success'),result.logs.join(' ')).toBe(true);
      expect(result.outputFiles).toHaveLength(1);
      const primary=await PDFDocument.load(result.finalBytes);
      const extracted=await PDFDocument.load(result.outputFiles[0].bytes);
      expect(primary.getPageCount()).toBe(count+1);expect(extracted.getPageCount()).toBe(selected.length);
      for(const [index,page] of extracted.getPages().entries()){
        const base=original.getPage(selected[index]-1);
        expect(page.getSize()).toEqual(base.getSize());
        expect((page.getRotation().angle+360)%360).toBe((base.getRotation().angle+90+360)%360);
      }
      expect((await PDFDocument.load(source)).getPageCount()).toBe(count);
      const sample={mode,outputBytes:result.finalBytes.byteLength,totalMs:end-start,cpuUserMs:cpu.user/1000,cpuSystemMs:cpu.system/1000,rssBefore:memoryBefore.rss,rssAfter:memoryAfter.rss,heapUsedBefore:memoryBefore.heapUsed,heapUsedAfter:memoryAfter.heapUsed,arrayBuffersBefore:memoryBefore.arrayBuffers,arrayBuffersAfter:memoryAfter.arrayBuffers};
      samples.push(sample);
      process.stdout.write('A22_WORKFLOW_TIMING '+JSON.stringify({fixture:fixture.name,pages:count,sourceBytes:source.byteLength,...sample,steps:steps.map(step=>({...step,ms:Math.round(step.ms)}))})+'\n');
      }
      const average=(mode:string,key:'totalMs'|'cpuUserMs'|'cpuSystemMs')=>{
        const values=samples.filter(s=>s.mode===mode).map(s=>s[key]);
        return values.reduce((sum,value)=>sum+value,0)/values.length;
      };
      process.stdout.write('A22_WORKFLOW_COMPARISON '+JSON.stringify({fixture:fixture.name,pages:count,comparison:'within-candidate legacy versus retained',legacyMs:average('legacy','totalMs'),retainedMs:average('main','totalMs'),legacyCpuMs:average('legacy','cpuUserMs')+average('legacy','cpuSystemMs'),retainedCpuMs:average('main','cpuUserMs')+average('main','cpuSystemMs'),samples})+'\n');
    },840_000);
  }
});
