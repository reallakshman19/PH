import {activeCadSheet,makeStandaloneCad} from './standaloneDocument';
import {useCadProjectEdits} from '../cad-modeling/cadProjectEditsStore';
import {getDocumentSessionGeneration} from '../session/store';
import {downloadBlob} from '../document/download';

export function captureStandaloneCadFile(){
  const sheet=activeCadSheet(),state=useCadProjectEdits.getState();
  if(!sheet||state.generation!==getDocumentSessionGeneration()||state.source!==null)
    throw Error('No standalone drawing is ready to save.');
  const payload=makeStandaloneCad(sheet,state.edits);
  const stem=sheet.title.replace(/[^a-z0-9._-]+/gi,'-').replace(/^-+|-+$/g,'')||'drawing';
  return {bytes:new TextEncoder().encode(JSON.stringify(payload)),name:stem+'.pdfhub.cad.json'};
}
export function downloadStandaloneCad():void{
  const {bytes,name}=captureStandaloneCadFile();
  downloadBlob(new Blob([new Uint8Array(bytes)],{type:'application/json'}),name);
}
