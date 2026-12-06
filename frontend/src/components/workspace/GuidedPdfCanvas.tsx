import { lazy, Suspense, useEffect, useRef, useState, type PointerEvent } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';
import { fitsSourcePage, rectFromDrag, type SourceRegion, type SourceRegionRect } from '@/core/engineering-workspace/sourceRegions';
import { captureEngineeringData, currentPdfSourceBytes, saveSourceRegion } from '@/core/engineering-workspace/store';
import { assertDocumentMutationOwner, isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';

const EngineeringV3 = lazy(() => import('../engineering-v3/EngineeringV3Workspace'));
const button = 'rounded-md border px-3 py-2 text-sm font-medium dark:border-slate-700';
const primary = 'rounded-md bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60';
const field = 'block w-full rounded border bg-white px-2 py-1.5 dark:border-slate-700 dark:bg-slate-900';

export type GuidedCrop = { pageNumber: number; rect: SourceRegionRect };
type Choice = 'general-cad' | 'piping' | 'schematic' | 'assembly-section' | 'section';
type Settings = { choice: Choice; view: 'plan' | 'elevation' | 'isometric'; lines: 'unknown' | 'centerline' | 'paired-outlines'; thick: boolean };
type Output = { page: PDFPageProxy; reference: ImageData; region: SourceRegion };
const DEFAULT: Settings = { choice:'general-cad', view:'plan', lines:'unknown', thick:false };
const CHOICES: Record<Choice, string> = {
  'general-cad':'General drawing (editable linework)', piping:'Piping drawing', schematic:'P&ID / PEFS (schematic)',
  'assembly-section':'Assembly section', section:'Pipe cross-section',
};

function proposedRegion(crop: GuidedCrop, id: string, settings: Settings): SourceRegion {
  const { choice, view, lines, thick }=settings;
  return {
    ...crop, id, name: 'Page '+crop.pageNumber+' crop', scale:'unknown',
    view: choice==='schematic'?'schematic':choice==='section'||choice==='assembly-section'?choice:choice==='piping'?view:'unknown',
    lines: choice==='schematic'?'centerline':choice==='piping'?lines:'unknown',
    recognition:{purpose:choice==='piping'||choice==='schematic'?choice:'general-cad',
      ...(choice==='piping'&&thick?{representation:'thick-line' as const}:{})},
  };
}

export function GuidedCropOverlay({ pageNumber, width, height, crop, onCrop }: {
  pageNumber:number; width:number; height:number; crop?:GuidedCrop; onCrop:(crop:GuidedCrop)=>void;
}) {
  const capture=useRef<{pointer:number; x:number; y:number} | null>(null);
  const [drag,setDrag]=useState<SourceRegionRect>();
  const [tooSmall,setTooSmall]=useState(false);
  function point(e:PointerEvent<HTMLDivElement>) {
    const r=e.currentTarget.getBoundingClientRect();
    return {x:Math.min(width,Math.max(0,(e.clientX-r.left)/r.width*width)),
      y:Math.min(height,Math.max(0,(e.clientY-r.top)/r.height*height))};
  }
  const rect=drag??(crop?.pageNumber===pageNumber?crop.rect:undefined);
  return <div role="group" aria-label={'Select Canvas area on PDF page '+pageNumber} data-testid={'guided-crop-page-'+pageNumber}
    className="absolute inset-0 z-[110] cursor-crosshair touch-none select-none"
    onClick={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}
    onPointerDown={e=>{
      if(e.button!==0||!e.isPrimary||capture.current)return;
      e.stopPropagation();e.preventDefault();
      capture.current={pointer:e.pointerId,...point(e)};e.currentTarget.setPointerCapture(e.pointerId);
      setTooSmall(false);
    }} onPointerMove={e=>{
      if(capture.current?.pointer!==e.pointerId)return;
      e.stopPropagation();setDrag(rectFromDrag(capture.current,point(e)));
    }} onPointerUp={e=>{
      if(capture.current?.pointer!==e.pointerId)return;
      e.stopPropagation();const next=rectFromDrag(capture.current,point(e));capture.current=null;setDrag(undefined);
      if(next.width<4||next.height<4){setTooSmall(true);return;}
      onCrop({pageNumber,rect:next});
    }} onLostPointerCapture={()=>{capture.current=null;setDrag(undefined);}}
    onPointerCancel={()=>{capture.current=null;setDrag(undefined);}}>
    {rect && <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
      <rect {...rect} fill="#0284c738" stroke="#0369a1" strokeWidth="2" strokeDasharray="6 3" vectorEffect="non-scaling-stroke"/>
    </svg>}
    {tooSmall&&<span role="status" className="pointer-events-none absolute left-2 top-2 rounded bg-white p-2 text-xs text-slate-900 shadow">Drag a larger rectangle.</span>}
  </div>;
}

export function GuidedCanvasReview({ pdf, owner, crop, onCancel, onRedraw, onOpen }: {
  pdf:PDFDocumentProxy; owner:DocumentMutationOwner; crop:GuidedCrop;
  onCancel:()=>void; onRedraw:()=>void; onOpen:(output:Output)=>void;
}) {
  const [id]=useState(()=>`region-${crypto.randomUUID()}`);
  const [settings,setSettings]=useState(DEFAULT);
  const [suggestion,setSuggestion]=useState<string>();
  const [suggesting,setSuggesting]=useState(true);
  const [opening,setOpening]=useState(false);
  const [manualChoice,setManualChoice]=useState(false);
  const [error,setError]=useState('');
  const touched=useRef(false);
  const openJob=useRef<AbortController|null>(null);
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{heading.current?.focus({preventScroll:true});},[]);
  useEffect(()=>{
    const ctl=new AbortController();
    void (async()=>{
      try {
        const [page, {acquireRegion}, {suggestRegionProfile, resolveRegionProfile}]=await Promise.all([
          pdf.getPage(crop.pageNumber), import('@/core/engineering-v3/acquisition'), import('@/core/engineering-v3/regionProfile'),
        ]);
        ctl.signal.throwIfAborted();assertDocumentMutationOwner(owner);
        const region=proposedRegion(crop,id,DEFAULT);
        const profile=resolveRegionProfile(proposedRegion(crop,id,{...DEFAULT,choice:'piping'})).engineeringProfile!;
        const docId=owner.session.documentKey??id;
        const acquired=await acquireRegion(page,{documentId:docId,revision:owner.session.activeRevisionId??docId,region},{...profile,source:'native'},undefined,ctl.signal);
        if(ctl.signal.aborted||!isDocumentMutationOwnerCurrent(owner))return;
        const guess=suggestRegionProfile({paths:acquired.paths,text:acquired.text});
        if (guess.purpose==='piping'||guess.purpose==='schematic') {
          setSuggestion('Suggested: '+CHOICES[guess.purpose]+'. '+guess.reason);
          if(!touched.current) setSettings({
            choice:guess.purpose, view:guess.view==='isometric'?'isometric':'plan',
            lines:guess.representation==='centerline'?'centerline':'unknown',thick:guess.representation==='thick-line',
          });
        } else if((acquired.imageXObjectCount??0)>0 && !acquired.paths.length) {
          setSuggestion('This area may be scanned. Use OCR tools to read text or tables.');
        } else {
          setSuggestion('No specific drawing type detected. General drawing is the fallback.');
        }
      } catch {
        if(!ctl.signal.aborted) setSuggestion('The drawing type could not be suggested. You can still choose it.');
      } finally { if(!ctl.signal.aborted)setSuggesting(false); }
    })();
    return ()=>ctl.abort();
  },[pdf,owner,crop,id]);
  useEffect(()=>()=>openJob.current?.abort(),[]);
  function update(patch:Partial<Settings>) { touched.current=true;setManualChoice(true);setSettings(old=>({...old,...patch})); }
  async function open() {
    if(openJob.current)return;
    touched.current=true;
    const ctl=new AbortController();openJob.current=ctl;setOpening(true);setError('');
    try {
      const page=await pdf.getPage(crop.pageNumber);
      ctl.signal.throwIfAborted();assertDocumentMutationOwner(owner);
      const {width,height}=page.getViewport({scale:1});
      if(!fitsSourcePage(crop.rect,width,height))throw new Error('This selection is outside the page. Draw it again.');
      const reference=await PdfRendererAdapter.rasterizePageRegion(page,{
        scale:Math.min(1.6,1800/Math.max(width,height)),signal:ctl.signal,includeNativeAnnotations:false,
      });
      ctl.signal.throwIfAborted();assertDocumentMutationOwner(owner);
      const draft=proposedRegion(crop,id,settings);
      const names=new Set((captureEngineeringData(currentPdfSourceBytes())?.regions??[]).map(region=>region.name));
      let name=draft.name;
      for(let n=2;names.has(name);n++)name=draft.name+' '+n;
      const region=saveSourceRegion(owner,{...draft,name});
      onOpen({page,region,reference});
    } catch (reason) {
      if(!ctl.signal.aborted)setError(reason instanceof Error?reason.message:'Could not open Canvas. You can try again.');
    } finally {
      openJob.current=null;
      if(!ctl.signal.aborted)setOpening(false);
    }
  }
  return <section aria-label="Review Canvas region" className="flex min-h-0 flex-1 flex-col bg-white dark:border-slate-700 dark:bg-slate-950">
    <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2">
      <h2 ref={heading} tabIndex={-1} className="mr-auto text-sm font-semibold">2. Review region · Page {crop.pageNumber}</h2>
      <button type="button" className={button} onClick={onCancel}>Cancel</button>
      <button type="button" className={button} disabled={opening} onClick={onRedraw}>Redraw</button>
      <button type="button" className={primary} onClick={()=>void open()} disabled={opening}>{opening?'Opening Canvas…':'Open editable Canvas'}</button>
    </div>
    <div className="min-h-0 flex-1 space-y-2 overflow-auto px-3 pb-2 text-xs">
      <div className="grid gap-2 @lg:grid-cols-3">
        <label>Drawing type<select className={field} value={settings.choice} disabled={opening} onChange={e=>update({choice:e.target.value as Choice})}>
          {Object.entries(CHOICES).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
        {settings.choice==='piping'&&<>
          <label>View<select className={field} value={settings.view} disabled={opening} onChange={e=>update({view:e.target.value as Settings['view']})}>
            <option value="plan">Plan</option><option value="isometric">Isometric</option><option value="elevation">Elevation</option>
          </select></label>
          <label>Lines represent<select className={field} value={settings.thick?'thick-line':settings.lines} disabled={opening}
            onChange={e=>update({thick:e.target.value==='thick-line',lines:e.target.value==='thick-line'?'unknown':e.target.value as Settings['lines']})}>
            <option value="unknown">Automatic</option><option value="centerline">Centerlines</option><option value="paired-outlines">Paired outlines (Pipe OD)</option><option value="thick-line">Thick strokes</option>
          </select></label>
        </>}
      </div>
      <p role="status">{manualChoice?'Using '+CHOICES[settings.choice]+'.':suggesting?'Checking the selected area for a drawing type…':suggestion} The original PDF stays unchanged.</p>
      {error&&<p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
    </div>
  </section>;
}

export type GuidedCanvasOutput = Output;
export function GuidedCanvasResult({pdf,owner,output,onBack,onLocateSourcePath}:{
  pdf:PDFDocumentProxy;owner:DocumentMutationOwner;output:Output;onBack:()=>void;
  onLocateSourcePath:(preview:SourceScenePreview,pathId:string)=>void;
}) {
  const back=useRef<HTMLButtonElement>(null);
  useEffect(()=>back.current?.focus({preventScroll:true}),[]);
  return <section aria-label="Editable Canvas" className="flex min-h-0 min-w-0 flex-1 flex-col bg-white dark:bg-slate-950">
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 dark:border-slate-700">
      <button type="button" ref={back} className={button} onClick={onBack}>Back to PDF</button>
      <h2 className="text-sm font-semibold">Editable Canvas · Page {output.region.pageNumber}</h2>
      <span className="text-xs text-slate-600 dark:text-slate-300">V3 project ZIP saves Canvas edits. Use Write → Save Project to include the original PDF.</span>
    </header>
    <ErrorBoundary zone="Editable Canvas">
      <Suspense fallback={<p role="status" className="p-4 text-sm">Loading editable Canvas…</p>}>
        <EngineeringV3 document={pdf} page={output.page} owner={owner} region={output.region}
          reference={output.reference} autoRun compactRecognition
          onLocateSourcePath={(preview,pathId)=>{onBack();onLocateSourcePath(preview,pathId);}}/>
      </Suspense>
    </ErrorBoundary>
  </section>;
}
