import {lazy,Suspense,useCallback,useRef,useState} from 'react';
import { FolderOpen } from 'lucide-react';
import { useToastStore } from '@/core/toast/store';
import { v4 as uuid } from 'uuid';
import {admitAndOpenPdfFile,firstAdmissionErrorMessage} from '@/core/admission/openPdf';
import {openWithPasswordRetry} from '@/core/pdf/passwordPromptBridge';
import {captureBlankReplacement,getBlankReplacementConfirmation,openStandaloneCad} from '@/core/document/newBlankDocument';
import {confirmStandaloneCadDiscard,makeStandaloneCad,type CadSheet} from '@/core/engineering-canvas/standaloneDocument';
import {publishStandaloneV3} from '@/core/engineering-v3/standaloneLive';

const StandaloneEngineeringCad=lazy(()=>import('../engineering-v3/StandaloneEngineeringCad'));

async function openCadDrawing(file:File) {
  const replacement=captureBlankReplacement();
  const {bindStandaloneV3Session,loadStandaloneCadFile}=await import('@/core/engineering-v3/standaloneFile');
  const loaded=await loadStandaloneCadFile(file,replacement.cadSheet??undefined);
  if(replacement.cadSheet ? !confirmStandaloneCadDiscard()
    : getBlankReplacementConfirmation(replacement)&&!window.confirm('Replace the current document? Save any unsaved work first.'))return;
  // File open creates a separately owned working drawing. A previously cached
  // drawing with the same original ID cannot overwrite the selected archive.
  const sheet={...loaded.sheet,id:uuid()};
  const session=bindStandaloneV3Session(sheet,loaded.session);
  openStandaloneCad(makeStandaloneCad(sheet,[]),replacement);
  publishStandaloneV3(sheet,session);
  if(typeof indexedDB!=='undefined')void Promise.all([
    import('@/core/engineering-v3/projectPersistence'),import('@/core/engineering-v3/projectSessions'),
  ]).then(([{persistProject},{engineeringSessions}])=>persistProject(sheet.id,engineeringSessions(sheet.id))).catch(()=>{});
}

export function useCadDrawingPicker() {
  const input = useRef<HTMLInputElement>(null);
  async function open(file: File) {
    try { await openCadDrawing(file); }
    catch (cause) { useToastStore.getState().addToast({ type: 'error', title: 'CAD open failed', message: cause instanceof Error ? cause.message : 'Unable to open CAD drawing.' }); }
  }
  const launch = useCallback(() => input.current?.click(), []);
  const picker = <input ref={input} type="file" accept=".zip,.json,application/zip,application/json" hidden aria-label="Open CAD drawing file"
    onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void open(file); }} />;
  return { launch, picker };
}

export function OpenCadDrawingButton({ mobile = false, onOpen }: { mobile?: boolean; onOpen: () => void }) {
  return <div className={mobile ? "flex min-w-0 flex-col text-xs" : "flex shrink-0 items-center gap-1 text-xs"}>
    <button type="button" className={`inline-flex shrink-0 items-center gap-1.5 rounded border px-2 text-xs font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800 ${mobile ? "min-h-11 min-w-0" : "h-7"}`} onClick={onOpen}><FolderOpen size={16} aria-hidden="true" />Open CAD drawing</button>
  </div>;
}

export function StandaloneCadWorkspace({sheet}:{sheet:CadSheet}){
  const [error,setError]=useState('');
  async function openDropped(file:File) {
    setError('');
    try {
      if(/\.(?:zip|json)$/i.test(file.name)){await openCadDrawing(file);return;}
      const {result,cancelledByPasswordPrompt}=await openWithPasswordRetry(
        (password)=>admitAndOpenPdfFile(file,'WORKSPACE_PICKER',{recoverEditableWriter:true,
          ...(password!==undefined?{password}:{})}),file.name);
      if(result.outcome!=='ACCEPTED'&&result.outcome!=='CANCELLED'&&!cancelledByPasswordPrompt)
        setError(firstAdmissionErrorMessage(result)??'Unable to open the dropped PDF.');
    } catch(e) {setError(e instanceof Error?e.message:'Unable to open the dropped file.');}
  }
  return <section className="flex h-full min-h-0 flex-1 flex-col" aria-label="Standalone CAD workspace"
    onDragOver={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.dataTransfer.dropEffect='copy';}}}
    onDrop={e=>{
      if(!e.dataTransfer.types.includes('Files'))return;
      e.preventDefault();
      const file=e.dataTransfer.files[0];
      if(file)void openDropped(file);
    }}>
    {error&&<p role="alert">{error}</p>}
    <Suspense fallback={<p role="status">Loading Canvas…</p>}><StandaloneEngineeringCad key={sheet.id} sheet={sheet}/></Suspense>
  </section>;
}
