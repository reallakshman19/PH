import React from 'react';
import {usePdfToWordRequest,claimPdfToWord,finishPdfToWord,canReuseFullWordSource} from '@/core/ocr/pdfToWordRequest';
import {isDocumentMutationOwnerCurrent} from '@/core/session/mutationOwner';
import {useSessionStore,getDocumentSessionGeneration} from '@/core/session/store';
import {useOcrStore} from '@/core/ocr/ocrStore';
import {resolveEffectiveOcrCoverage} from '@/core/ocr/ocrCoverage';
import {downloadOcrDocx,useOcrWordOptions} from '@/core/ocr/export/downloadOcrDocx';
import {useToastStore} from '@/core/toast/store';
import type {UseOcrRunWorkflowResult} from './useOcrRunWorkflow';

export function usePdfToWordCommand(workflow:UseOcrRunWorkflowResult,pdfBytes:Uint8Array|null,onReadAll:()=>void){
 const request=usePdfToWordRequest(s=>s.request);
 const generation=useSessionStore(getDocumentSessionGeneration);
 const revision=useSessionStore(s=>s.activeRevisionId);
 const active=React.useRef<{id:string;controller:AbortController;owner:NonNullable<typeof request>['owner']}|null>(null);
 const [status,setStatus]=React.useState('');
 const cancel=()=>{
  const running=active.current;
  if(running){running.controller.abort();finishPdfToWord(running.id);workflow.cancelActiveOcr();}
  else if(request)finishPdfToWord(request.id);
  setStatus('Word conversion cancelled. Source remains unchanged.');
 };
 React.useEffect(()=>()=>{const running=active.current;if(running){running.controller.abort();finishPdfToWord(running.id);active.current=null;}},[]);
 React.useEffect(()=>{
  const running=active.current;
  if(running&&!isDocumentMutationOwnerCurrent(running.owner)){running.controller.abort();finishPdfToWord(running.id);}
  if(request&&!isDocumentMutationOwnerCurrent(request.owner))finishPdfToWord(request.id);
 },[generation,revision,request]);
 React.useEffect(()=>{
  if(!request||request.claimed||workflow.isRunning||!pdfBytes?.length)return;
  let disposed=false;
  // Defer claim until the actual mounted panel is stable (including React
  // StrictMode's setup/cleanup replay). Only one panel can claim the token.
  void Promise.resolve().then(async()=>{
   if(disposed||!claimPdfToWord(request.id))return;
   const controller=new AbortController(),owner=request.owner,wordOptions={...useOcrWordOptions.getState()};
   active.current={id:request.id,controller,owner};
   const current=()=>!controller.signal.aborted&&isDocumentMutationOwnerCurrent(owner)&&active.current?.id===request.id;
   const notify=(message:string,type:'info'|'error'='info')=>{if(current()){setStatus(message);useToastStore.getState().addToast({type,title:'Convert PDF to Word',message});}};
   try{
    onReadAll();
    const before=useOcrStore.getState();
    const session=owner.session;
    let result=before.correctedResult;
    if(before.sourceFingerprintMismatch||!canReuseFullWordSource(result,session.documentKey,session.activeRevisionId,session.pageCount)){
     setStatus('Recognizing all '+session.pageCount+' pages for Word…');
     const completed=await workflow.runAllOcr();
     if(!current())return;
     if(!completed){notify('Conversion did not finish. Review OCR status or retry; no file was downloaded.');return;}
     result=useOcrStore.getState().correctedResult;
    }
    if(!current())return;
    if(useOcrStore.getState().sourceFingerprintMismatch||!result||result.documentFingerprint!==session.documentKey||result.coverage?.revisionId!==session.activeRevisionId){
     notify('No current-revision OCR output is available. Retry recognition.');return;
    }
    const coverage=resolveEffectiveOcrCoverage(result);
    if(coverage.downloadMode==='disabled'){notify('No usable OCR output yet. Review the OCR results.');return;}
    const partial=!canReuseFullWordSource(result,session.documentKey,session.activeRevisionId,session.pageCount);
    setStatus('Building '+(partial?'partial ':'')+'Word document…');
    const message=await downloadOcrDocx({result,title:session.fileName,partial,source:{pdfBytes,pageGraph:session.pageGraph,...wordOptions,entryPoint:'file-convert'},signal:controller.signal,isCurrent:current});
    if(message)notify(message);
   }catch(cause){notify('Word conversion failed: '+String(cause),'error');}
   finally{if(active.current?.id===request.id)active.current=null;finishPdfToWord(request.id);}
  });
  return()=>{disposed=true;};
 },[request,workflow.isRunning,workflow.runAllOcr,pdfBytes,onReadAll]);
 return {status,busy:!!request,cancel};
}
