import {create} from 'zustand';
import {downloadBlob} from '../../document/download';
import type {OcrDocumentResult} from '../types';
import type {OcrDocxSourceOptions} from './ocrDocxSourceImages';

type WordOptions={preserveSourcePageGeometry:boolean;reflowContinuedTables:boolean;deduplicateImageText:boolean;continuationCaptionsOutsideTable:boolean};
/** Same user-configurable options for both existing Download DOCX and the
 * File command. The initial choices are the existing export UI choices. */
export const useOcrWordOptions=create<WordOptions>(()=>({preserveSourcePageGeometry:false,reflowContinuedTables:false,deduplicateImageText:false,continuationCaptionsOutsideTable:false}));
export function chooseOcrWordOption(option:keyof WordOptions,checked:boolean){
 useOcrWordOptions.setState(current=>({...current,[option]:checked,...(checked&&(option==='preserveSourcePageGeometry'||option==='reflowContinuedTables')?{[option==='preserveSourcePageGeometry'?'reflowContinuedTables':'preserveSourcePageGeometry']:false}:{})}));
}
export async function downloadOcrDocx(input:{result:OcrDocumentResult;title?:string|null;partial:boolean;source?:OcrDocxSourceOptions;signal:AbortSignal;isCurrent?:()=>boolean}):Promise<string|undefined>{
 const {result,title,partial,source,signal,isCurrent}=input;
 const current=()=>!signal.aborted&&(isCurrent?.()??true);
 if(!current())return;
 const {exportOcrDocumentDocx}=await import('./exportOcrDocumentDocx');
 if(!current())return;
 const name=(title??'document').replace(/\.pdf$/i,'');
 const output=await exportOcrDocumentDocx(result,name,{...source,signal});
 if(!current())return;
 if(!output.bytes.length)return 'Word export produced no file. '+output.diagnostics.map(d=>d.message).join(' ');
 downloadBlob(new Blob([output.bytes.slice()],{type:output.mimeType}),name+(partial||output.fatal?'-partial':'')+'.docx');
 return (partial||output.fatal?'Downloaded partial Word document (':'Downloaded Word document (')+output.sourcePageCount+' source pages). '+[...output.warnings,...output.diagnostics.filter(d=>d.level!=='info').map(d=>d.message)].join(' ');
}
