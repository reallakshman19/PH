import {create} from 'zustand';
import {downloadBlob} from '../../document/download';
import type {OcrDocumentResult} from '../types';
import type {OcrDocxSourceOptions} from './ocrDocxSourceImages';
import {createOcrDocxReceipt} from './ocrDocxReceipt';

type WordOptions={preserveSourcePageGeometry:boolean;reflowContinuedTables:boolean;deduplicateImageText:boolean;continuationCaptionsOutsideTable:boolean;downloadReceipt:boolean};
/** Same user-configurable options for both existing Download DOCX and the
 * File command. The initial choices are the existing export UI choices. */
export const WORD_LAYOUT_STORAGE_KEY='docplane.word-layout';
export type WordLayout='source-layout'|'natural-flow';
function savedSourceLayout():boolean{
 try{return typeof localStorage!=='undefined'&&localStorage.getItem(WORD_LAYOUT_STORAGE_KEY)==='source-layout';}catch{return false;}
}
export const useOcrWordOptions=create<WordOptions>(()=>({preserveSourcePageGeometry:savedSourceLayout(),reflowContinuedTables:false,deduplicateImageText:false,continuationCaptionsOutsideTable:false,downloadReceipt:false}));
export function chooseOcrWordOption(option:keyof WordOptions,checked:boolean){
 useOcrWordOptions.setState(current=>({...current,[option]:checked,...(checked&&(option==='preserveSourcePageGeometry'||option==='reflowContinuedTables')?{[option==='preserveSourcePageGeometry'?'reflowContinuedTables':'preserveSourcePageGeometry']:false}:{})}));
 if(option==='preserveSourcePageGeometry'||option==='reflowContinuedTables'){
  try{if(typeof localStorage!=='undefined')localStorage.setItem(WORD_LAYOUT_STORAGE_KEY,useOcrWordOptions.getState().preserveSourcePageGeometry?'source-layout':'natural-flow');}catch{/* A storage failure must not prevent conversion. */}
 }
}
export function chooseWordLayout(layout:WordLayout){
 chooseOcrWordOption('preserveSourcePageGeometry',layout==='source-layout');
}
export async function downloadOcrDocx(input:{result:OcrDocumentResult;title?:string|null;partial:boolean;source?:OcrDocxSourceOptions;signal:AbortSignal;isCurrent?:()=>boolean}):Promise<string|undefined>{
 const {result,title,partial,signal,isCurrent}=input;
 // Capture the chosen options once so the receipt describes the exact export.
 const source=input.source?{...input.source}:undefined;
 const current=()=>!signal.aborted&&(isCurrent?.()??true);
 if(!current())return;
 const {exportOcrDocumentDocx}=await import('./exportOcrDocumentDocx');
 if(!current())return;
 const name=(title??'document').replace(/\.pdf$/i,'');
 const startedAt=new Date().toISOString(),started=performance.now(),runId=crypto.randomUUID();
 const output=await exportOcrDocumentDocx(result,name,{...source,signal});
 const durationMs=performance.now()-started;
 if(!current())return;
 if(!output.bytes.length)return 'Word export produced no file. '+output.diagnostics.map(d=>d.message).join(' ');
 const filename=name+(partial||output.fatal?'-partial':'')+'.docx';
 let receiptNotice='',receiptBlob:Blob|undefined;
 if(source?.downloadReceipt){
  try{
   const receipt=await createOcrDocxReceipt({result,source,output,partial,identity:{runId,startedAt,durationMs,
    buildSha:typeof import.meta.env.VITE_DOCPLANE_BUILD_SHA==='string'?import.meta.env.VITE_DOCPLANE_BUILD_SHA:null}});
   receiptBlob=new Blob([JSON.stringify(receipt,null,2)],{type:'application/json'});
  }catch{receiptNotice=' Word downloaded; export receipt unavailable.';}
 }
 if(!current())return;
 downloadBlob(new Blob([output.bytes.slice()],{type:output.mimeType}),filename);
 if(receiptBlob){try{downloadBlob(receiptBlob,filename+'-receipt.json');receiptNotice=' Export receipt downloaded (run '+runId+').';}catch{receiptNotice=' Word downloaded; export receipt unavailable.';}}
 return (partial||output.fatal?'Downloaded partial Word document (':'Downloaded Word document (')+output.sourcePageCount+' source pages). '+[...output.warnings,...output.diagnostics.filter(d=>d.level!=='info').map(d=>d.message)].join(' ')+receiptNotice;
}
