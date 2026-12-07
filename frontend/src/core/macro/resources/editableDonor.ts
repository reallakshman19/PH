import {v4 as uuidv4} from 'uuid';
import type {WriterElementV2} from '@/core/writer-v2/types';
import {selectWorkflowDonorPages} from './donorPages';
import {parsePageRangeString} from '@/core/pages/pageRangeParser';
import {PdfEditAdapter} from '@/adapters/pdf-edit/PdfEditAdapter';
import {throwIfAborted} from '@/core/cancellation/operationCancellation';
import type {MacroExecutionContext} from '../types';

export interface PreparedWorkflowDonor {bytes:Uint8Array;elements:WriterElementV2[];warnings:string[];pageCount?:number}
export async function prepareWorkflowDonor(bytes:Uint8Array,range:string|undefined,ctx:MacroExecutionContext):Promise<PreparedWorkflowDonor>{
  const signal=ctx.options?.abortSignal;
  const fingerprint=ctx.options?.__terminalWriterTable?ctx.options.__writerFingerprint:undefined;
  const warnings:string[]=[];
  if((fingerprint||ctx.options?.__writerFingerprint)&&bytes.byteLength>=5&&new TextDecoder().decode(bytes.subarray(0,5))==='%PDF-'){
    try{
      const {readDetachedEmbeddedWriterProject}=await import('@/core/writer-v2/export/projectImportController');
      const project=await readDetachedEmbeddedWriterProject(bytes,signal);
      if(project?.elements.length){
        if(!fingerprint)throw Error('This workflow sequence cannot yet carry donor editable objects.');
        if(project.assets.length||project.elements.some(e=>e.assetIds?.length||e.imageAssetId||e.flowToPages||e.pdfFlowSlots?.length||e.pdfFlowBasis)||project.ocrProject||project.engineeringProject||project.engineeringV3)throw Error('Donor contains assets, flow or project-level dependencies that are not yet transferable.');
        const count=project.originalPdfPageCount;
        const indices=range===undefined||range.trim().toLowerCase()==='all'?Array.from({length:count},(_,i)=>i):parsePageRangeString(range,count).pageIndices;
        if(!indices?.length)throw Error('Donor page range is unavailable.');
        const selected=await selectWorkflowDonorPages(project.originalPdfBytes,range,signal);
        const elements:WriterElementV2[]=indices.flatMap((pageIndex,index)=>project.elements.filter(e=>e.pageIndex===pageIndex).map(e=>({...e,id:uuidv4(),documentFingerprint:fingerprint,pageIndex:index,pageId:undefined})));
        return {bytes:selected,elements,warnings:project.warnings,pageCount:indices.length};
      }
    }catch(error){throwIfAborted(signal,'editable donor');if(ctx.options?.editableFallback==='skip')throw Error('Editable donor transfer unavailable; visible fallback disabled. '+String(error));warnings.push('Editable donor transfer unavailable; retained visible PDF. '+String(error));}
  }
  const selected=await selectWorkflowDonorPages(bytes,range,signal);
  return {bytes:selected,elements:[],warnings,...(fingerprint&&bytes.byteLength>=5?{pageCount:await PdfEditAdapter.countPages(selected,{signal})}:{})};
}
export function donorWriterEffect(donor:PreparedWorkflowDonor,offset:number):import('../registry').SideEffect[]{
  return donor.elements.length?[{type:'writer_table_staged',elements:donor.elements.map(element=>({...element,pageIndex:element.pageIndex+offset}))}]:[];
}
