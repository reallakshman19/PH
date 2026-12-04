import {lazy,Suspense,useMemo,useRef,useState} from 'react';
import {admitAndOpenPdfFile,firstAdmissionErrorMessage} from '@/core/admission/openPdf';
import {openWithPasswordRetry} from '@/core/pdf/passwordPromptBridge';
import {captureDocumentMutationOwner} from '@/core/session/mutationOwner';
import {captureBlankReplacement,getBlankReplacementConfirmation,openStandaloneCad} from '@/core/document/newBlankDocument';
import {confirmStandaloneCadDiscard,parseStandaloneCad,type CadSheet} from '@/core/engineering-canvas/standaloneDocument';
import {downloadStandaloneCad} from '@/core/engineering-canvas/standalonePersistence';
import type {SourceScenePreview} from '@/core/cad-modeling/sourceSceneStore';
import {SourceCadPreview} from './SourceCadPreview';

const StandaloneEngineeringCad=lazy(()=>import('../engineering-v3/StandaloneEngineeringCad'));

export function OpenCadDrawingButton(){
  const input=useRef<HTMLInputElement>(null);
  const [error,setError]=useState('');
  async function open(file:File){
    const replacement=captureBlankReplacement();
    try{
      const payload=parseStandaloneCad(JSON.parse(await file.text()));
      if(replacement.cadSheet ? !confirmStandaloneCadDiscard()
        : getBlankReplacementConfirmation(replacement)&&!window.confirm('Replace the current document? Save any unsaved work first.'))return;
      openStandaloneCad(payload,replacement);
      setError('');
    }catch(e){setError(e instanceof Error?e.message:'Unable to open CAD drawing.');}
  }
  return <div className="flex flex-wrap items-center gap-1 text-xs">
    <button type="button" className="rounded border px-2 py-1" onClick={()=>input.current?.click()}>Open CAD drawing</button>
    <input ref={input} type="file" accept=".json,.pdfhub.cad.json,application/json" hidden aria-label="Open CAD drawing file"
      onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)void open(file);}}/>
    {error&&<span role="alert">{error}</span>}
  </div>;
}

export function StandaloneCadWorkspace({sheet}:{sheet:CadSheet}){
  const [error,setError]=useState('');
  const [v3,setV3]=useState(false);
  const preview=useMemo<SourceScenePreview>(()=>({
    id:sheet.id,owner:captureDocumentMutationOwner(),
    scene:{pageNumber:1,width:sheet.width,height:sheet.height,region:{x:0,y:0,width:sheet.width,height:sheet.height},
      paths:[],outside:0,imageOps:0,clipOps:0,layers:[]},
    reference:new ImageData(1,1),verifiedPathHashes:new Map(),withheldEdits:0,standalone:sheet,
  }),[sheet]);
  async function openDroppedPdf(file:File) {
    setError('');
    try {
      const {result,cancelledByPasswordPrompt}=await openWithPasswordRetry(
        (password)=>admitAndOpenPdfFile(file,'WORKSPACE_PICKER',{recoverEditableWriter:true,
          ...(password!==undefined?{password}:{})}),file.name);
      if(result.outcome!=='ACCEPTED'&&result.outcome!=='CANCELLED'&&!cancelledByPasswordPrompt)
        setError(firstAdmissionErrorMessage(result)??'Unable to open the dropped PDF.');
    } catch(e) {setError(e instanceof Error?e.message:'Unable to open the dropped PDF.');}
  }
  if(v3)return <Suspense fallback={<p>Loading Engineering V3…</p>}><StandaloneEngineeringCad key={sheet.id} sheet={sheet} onBack={()=>setV3(false)}/></Suspense>;
  return <section className="flex h-full min-h-0 flex-1 flex-col" aria-label="Standalone CAD workspace"
    onDragOver={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.dataTransfer.dropEffect='copy';}}}
    onDrop={e=>{
      if(!e.dataTransfer.types.includes('Files'))return;
      e.preventDefault();
      const file=e.dataTransfer.files[0];
      if(file)void openDroppedPdf(file);
    }}>
    <header className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-xs">
      <div><strong>{sheet.title}</strong> · Native CAD · {(sheet.width*25.4/72).toFixed(1)} × {(sheet.height*25.4/72).toFixed(1)} mm · 1:{sheet.calibration.scaleRatio} · {sheet.calibration.unit}</div>
      <button type="button" className="rounded border px-2 py-1" onClick={()=>setV3(true)}>Engineering V3</button><button type="button" className="rounded border px-2 py-1 font-semibold" onClick={()=>{try{downloadStandaloneCad();setError('');}catch(e){setError(e instanceof Error?e.message:'CAD save failed.');}}}>Save CAD drawing</button>
      {error&&<span role="alert">{error}</span>}
    </header>
    <SourceCadPreview key={sheet.id} preview={preview}/>
  </section>;
}
