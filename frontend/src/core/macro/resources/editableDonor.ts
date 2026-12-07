import {v4 as uuidv4} from 'uuid';
import type {WriterElementV2} from '@/core/writer-v2/types';
import type {WriterAssetRecordV2} from '@/core/writer-v2/persistence/indexedDbWriterStore';
import {selectWorkflowDonorPages} from './donorPages';
import {parsePageRangeString} from '@/core/pages/pageRangeParser';
import {PdfEditAdapter} from '@/adapters/pdf-edit/PdfEditAdapter';
import {throwIfAborted} from '@/core/cancellation/operationCancellation';
import type {MacroExecutionContext} from '../types';
import {workflowElementAssetIds,rebindWorkflowElementAssets} from './writerAssetReferences';
import {remapWorkflowProject,hasWorkflowProject,type WorkflowProjectDependencies} from '../workflowProjectDependencies';
import {rebaseWorkflowFlow,workflowFlowCrossesSelection} from '../workflowWriterState';
import {partitionWorkflowTable} from '../workflowTablePartition';

export interface PreparedWorkflowDonor {bytes:Uint8Array;elements:WriterElementV2[];assets?:WriterAssetRecordV2[];warnings:string[];pageCount?:number;project?:WorkflowProjectDependencies;recoveryBytes?:Uint8Array}
export async function prepareWorkflowDonor(bytes:Uint8Array,range:string|undefined,ctx:MacroExecutionContext):Promise<PreparedWorkflowDonor>{
  const signal=ctx.options?.abortSignal;
  const fingerprint=ctx.options?.__terminalWriterTable?ctx.options.__writerFingerprint:undefined;
  const warnings:string[]=[];
  let recoveryBytes:Uint8Array|undefined;
  if((fingerprint||ctx.options?.__writerFingerprint)&&bytes.byteLength>=5&&new TextDecoder().decode(bytes.subarray(0,5))==='%PDF-'){
    try{
      const {readDetachedEmbeddedWriterProject}=await import('@/core/writer-v2/export/projectImportController');
      const project=await readDetachedEmbeddedWriterProject(bytes,signal);
      if(project&&(project.elements.length||project.ocrProject||project.engineeringProject||project.engineeringV3)){
        recoveryBytes=bytes;
        if(!fingerprint)throw Error('This workflow sequence cannot yet carry donor editable objects.');
        if(project.elements.some(e=>e.flowToPages))throw Error('Donor contains standalone flow geometry that cannot be mapped to the host.');
        const count=project.originalPdfPageCount;
        const indices=range===undefined||range.trim().toLowerCase()==='all'?Array.from({length:count},(_,i)=>i):parsePageRangeString(range,count).pageIndices;
        if(!indices?.length)throw Error('Donor page range is unavailable.');
        let sourceElements=project.elements;
        const crosses=workflowFlowCrossesSelection(sourceElements,indices);
        if(crosses){
          const partition=await partitionWorkflowTable(project.originalPdfBytes,{elements:[...sourceElements],assets:[...project.assets]},indices,signal);
          if(!partition)throw Error('Selected donor range separates a source block or merged table group that cannot be represented independently; original editable donor retained.');
          sourceElements=partition.elements;
        }
        const indexByPage=new Map(indices.map((page,index)=>[page,index]));
        const selected=await selectWorkflowDonorPages(project.originalPdfBytes,range,signal);
        const elements:WriterElementV2[]=indices.flatMap((pageIndex,index)=>sourceElements.filter(e=>e.pageIndex===pageIndex).map(e=>({...e,...rebaseWorkflowFlow(e,old=>indexByPage.get(old)),id:uuidv4(),documentFingerprint:fingerprint,pageIndex:index,pageId:undefined})));
        const assetIds=new Set(elements.flatMap(element=>workflowElementAssetIds(element,project.assets)));
        const ids=new Map<string,string>();
        const assets=project.assets.filter(a=>assetIds.has(a.id)).map(a=>{const id=uuidv4();ids.set(a.id,id);return {...a,id,documentFingerprint:fingerprint};});
        if(ids.size!==assetIds.size)throw Error('Selected donor contains missing image assets.');
        const rebound=elements.map(element=>rebindWorkflowElementAssets(element,project.assets,ids));
        const dependencies:WorkflowProjectDependencies={fingerprint,ocrProject:project.ocrProject,engineering:project.engineeringProject?{objects:project.engineeringProject.objects,calibrations:project.engineeringProject.calibrations,regions:project.engineeringProject.regions,recognitionGroups:project.engineeringProject.recognitionGroups}:undefined,engineeringV3:project.engineeringV3};
        const hasDependencies=hasWorkflowProject(dependencies);
        const transferred=hasDependencies&&ctx.options?.__detachedWriterPublication?(ctx.options.__dependencies?await ctx.options.__dependencies.remap(dependencies,[...indexByPage],signal):remapWorkflowProject(dependencies,old=>indexByPage.get(old))):undefined;
        if(hasDependencies)warnings.push('Full donor project retained separately; page-local data transfers where compatible with the output project.');
        return {bytes:selected,elements:rebound,assets:assets.length?assets:undefined,warnings:[...project.warnings,...warnings,...(transferred?.warnings??[])],pageCount:indices.length,project:transferred,recoveryBytes:hasDependencies?recoveryBytes:undefined};
      }
    }catch(error){throwIfAborted(signal,'editable donor');if(ctx.options?.editableFallback==='skip')throw Error('Editable donor transfer unavailable; visible fallback disabled. '+String(error));warnings.push('Editable donor transfer unavailable; retained visible PDF. '+String(error));}
  }
  const selected=await selectWorkflowDonorPages(bytes,range,signal);
  return {bytes:selected,elements:[],warnings,recoveryBytes,...(fingerprint&&bytes.byteLength>=5?{pageCount:await PdfEditAdapter.countPages(selected,{signal})}:{})};
}
export async function donorWriterEffectAsync(donor:PreparedWorkflowDonor,offset:number,ctx:MacroExecutionContext):Promise<import('../registry').SideEffect[]>{
  if(!donor.project||!ctx.options?.__dependencies)return donorWriterEffect(donor,offset);
  const count=donor.pageCount??await PdfEditAdapter.countPages(donor.bytes,{signal:ctx.options.abortSignal});
  const project=await ctx.options.__dependencies.remap(donor.project,Array.from({length:count},(_,index)=>[index,index+offset]),ctx.options.abortSignal,offset===0);
  const effects=donorWriterEffect({...donor,project:undefined},offset);
  if(project){const staged=effects.find(effect=>effect.type==='writer_table_staged');if(staged)staged.project=project;else effects.unshift({type:'writer_table_staged',elements:[],project});}
  return effects;
}
export function donorWriterEffect(donor:PreparedWorkflowDonor,offset:number):import('../registry').SideEffect[]{
  const effects:import('../registry').SideEffect[]=[];
  if(donor.elements.length||donor.project)effects.push({type:'writer_table_staged',elements:donor.elements.map(element=>({...element,...rebaseWorkflowFlow(element,index=>index>=0?index+offset:undefined),pageIndex:element.pageIndex+offset})),assets:donor.assets,project:remapWorkflowProject(donor.project,index=>index+offset)});
  if(donor.recoveryBytes)effects.push({type:'output_file',name:'Original-donor-'+uuidv4().slice(0,8)+'.pdf',bytes:donor.recoveryBytes,recoveryCopy:true});
  return effects;
}
