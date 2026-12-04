import {activeCadSheet,makeStandaloneCad} from './standaloneDocument';
import {useCadProjectEdits} from '../cad-modeling/cadProjectEditsStore';
import {getDocumentSessionGeneration} from '../session/store';
import {downloadBlob} from '../document/download';

export function downloadStandaloneCad():void{
  const sheet=activeCadSheet(),state=useCadProjectEdits.getState();
  if(!sheet||state.generation!==getDocumentSessionGeneration()||state.source!==null)
    throw Error('No standalone drawing is ready to save.');
  const payload=makeStandaloneCad(sheet,state.edits);
  const stem=sheet.title.replace(/[^a-z0-9._-]+/gi,'-').replace(/^-+|-+$/g,'')||'drawing';
  downloadBlob(new Blob([JSON.stringify(payload)],{type:'application/json'}),stem+'.pdfhub.cad.json');
}
