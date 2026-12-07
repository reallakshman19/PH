import {lazy,Suspense,useState,useMemo,useEffect} from 'react';
import type {CadSheet} from '@/core/engineering-canvas/standaloneDocument';
import {captureDocumentMutationOwner} from '@/core/session/mutationOwner';
import {editsForCadPreview} from '@/core/cad-modeling/cadProjectEditsStore';
import type {CadEditBackend} from '@/core/engineering-canvas/cadEditBackend';
import type {SourceScenePreview} from '@/core/cad-modeling/sourceSceneStore';
import {SourceCadPreview} from '../cad/SourceCadPreview';
import {standaloneV3Session,convertStandaloneSelection} from '@/core/engineering-v3/standalone';
import {dispatchEngineering,editedModel,type EditSession} from '@/core/engineering-v3/editing';
import {projectUnifiedCad} from '@/core/engineering-v3/unifiedCad';
import {engineeringSessions} from '@/core/engineering-v3/sharedProject';
import {sessionDocument} from '@/core/engineering-v3/projectArchive';
import {loadProject,persistProject} from '@/core/engineering-v3/projectPersistence';
import {deriveQuantities,quantitiesCsv} from '@/core/engineering-v3/quantities';
import {exportStandaloneLegacyNativeFile,saveStandaloneV3File} from '@/core/engineering-v3/standaloneFile';
import {currentStandaloneV3,publishStandaloneV3,standaloneV3FileName,standaloneV3Key,stepStandaloneV3,useStandaloneV3History} from '@/core/engineering-v3/standaloneLive';
import {downloadBlob} from '@/core/document/download';

import {exportV3Coordinates} from '@/core/engineering-v3/coordinateExport';
import {physicalMeshProjection} from '@/core/engineering-v3/meshProjection';

const V3ThreeD=lazy(()=>import('./V3ThreeD'));
const btn='rounded border px-2 py-1 max-md:min-h-11 disabled:opacity-50';
const field='w-24 rounded border bg-transparent px-2 py-1';

export default function StandaloneEngineeringCad({sheet}:{sheet:CadSheet}){
 const [owner]=useState(captureDocumentMutationOwner);
 const [initial]=useState(()=>standaloneV3Session(sheet,editsForCadPreview(owner)));
 const session=useStandaloneV3History()??initial;
 const [selection,setSelection]=useState<readonly string[]>([]),[notice,setNotice]=useState('');
 const [showMto,setShowMto]=useState(false);
 const [view,setView]=useState<'2d'|'3d'>('2d');
 const [tag,setTag]=useState(''),[od,setOd]=useState('');
 const [exporting3d,setExporting3d]=useState(false);
 const preview=useMemo<SourceScenePreview>(()=>({id:sheet.id,owner,scene:{pageNumber:1,width:sheet.width,height:sheet.height,region:{x:0,y:0,width:sheet.width,height:sheet.height},paths:[],outside:0,imageOps:0,clipOps:0,layers:[]},reference:new ImageData(1,1),verifiedPathHashes:new Map(),withheldEdits:0,standalone:sheet}),[sheet,owner]);
 useEffect(()=>{
  if(currentStandaloneV3(sheet)||typeof indexedDB==='undefined')return;
  let live=true;
  void loadProject(sheet.id).then(archive=>{
    if(!live||!archive||currentStandaloneV3(sheet))return;
    const saved=archive.regions.find(row=>row.key===standaloneV3Key(sheet));
    if(saved)publishStandaloneV3(sheet,sessionDocument(saved.document));
  }).catch(()=>{if(live)setNotice('Local recovery unavailable. ZIP export remains available.');});
  return()=>{live=false;};
 },[sheet]);
 function commit(next:EditSession){
  publishStandaloneV3(sheet,next);
  if(typeof indexedDB!=='undefined')void persistProject(sheet.id,engineeringSessions(sheet.id)).catch(()=>setNotice('Local save unavailable. Save the drawing ZIP.'));
 }
 const current=()=>currentStandaloneV3(sheet)??session;
 const projection=projectUnifiedCad(session.present);
 const backend:CadEditBackend={edits:projection.edits,getEdits:()=>projectUnifiedCad(current().present).edits,execute:(commands,intent)=>commit(dispatchEngineering(current(),{type:'native-transaction',commands,intent})),step:direction=>stepStandaloneV3(sheet,direction),isProjectedRoute:id=>projection.bindings.has(id),canUndo:session.past.length>0,canRedo:session.future.length>0,onSelection:setSelection};
 const model=useMemo(()=>editedModel(session.present),[session.present]);
 const quantities=useMemo(()=>showMto?deriveQuantities(model):undefined,[model,showMto]);
 const physical=useMemo(()=>view==='3d'?physicalMeshProjection(model):undefined,[model,view]);
 const selectedRoutes=selection.flatMap(id=>projection.bindings.get(id)??[]);
 const options=session.present.options;
 function setJoin(value:string) {
  const mm=value.trim()?Number(value):6;
  if(!Number.isFinite(mm)||mm<0){setNotice('Enter a non-negative sheet tolerance.');return;}
  const prev=current();
  if((prev.present.options.topology?.joinSheetMm??6)===mm)return;
  commit(dispatchEngineering(prev,{type:'options',options:{...prev.present.options,topology:{...prev.present.options.topology,joinSheetMm:mm}}}));
 }
 function setElevation(value:string) {
  const z=value.trim()?Number(value):undefined;
  if(z!==undefined&&!Number.isFinite(z)){setNotice('Enter a numeric elevation.');return;}
  const prev=current(),spatial=prev.present.options.spatial;
  if(spatial?.modelOrigin?.z===z)return;
  commit(dispatchEngineering(prev,{type:'options',options:{...prev.present.options,spatial:{...spatial,modelOrigin:{...spatial?.modelOrigin,z}}}}));
 }
 function assignSelected() {
  const patch={...(tag.trim()?{lineTag:tag.trim()}:{}),...(od.trim()?{outsideDiameterMm:Number(od)}:{})};
  if(patch.outsideDiameterMm!==undefined&&(!Number.isFinite(patch.outsideDiameterMm)||patch.outsideDiameterMm<=0)){
   setNotice('Outside diameter must be a positive number.');return;
  }
  if(!Object.keys(patch).length)return;
  const prev=current(),active=projectUnifiedCad(prev.present);
  const ids=new Set(selection.flatMap(id=>active.bindings.get(id)??[]));
  if(!ids.size)return;
  commit(dispatchEngineering(prev,{type:'batch',commands:[...ids].map(routeId=>({type:'attributes' as const,routeId,patch}))}));
  setNotice('Selected route properties updated.');
 }
 function exportCoordinates(partial:boolean) {
  const output=exportV3Coordinates(editedModel(current().present));
  if(!partial&&!output.rows.length){setNotice('No complete XYZ coordinates. Export partial XYZ / topology instead.');return;}
  downloadBlob(new Blob([partial?JSON.stringify(output,null,2):output.tsv],{type:partial?'application/json':'text/tab-separated-values'}),partial?'canvas-partial-xyz.json':'canvas-coordinates.tsv');
  setNotice(output.rows.length+' coordinate rows exported; '+output.missing.length+' routes have incomplete XYZ.');
 }
 async function export3d() {
  const {items}=physicalMeshProjection(editedModel(current().present));
  if(!items.length)return;
  setExporting3d(true);
  try {
   const {embedU3DMeshInPdf}=await import('@/core/cad-3d/pdf3dAnnotation');
   const {pdfBytes}=await embedU3DMeshInPdf(null,items.map(item=>item.mesh),{annotationName:'Canvas_physical_model',viewName:'Physical model',compressStream:true});
   downloadBlob(new Blob([new Uint8Array(pdfBytes)],{type:'application/pdf'}),'canvas-3d.pdf');
   setNotice('Native 3D PDF exported. A viewer with U3D support is needed.');
  } catch(e){setNotice(String(e));} finally {setExporting3d(false);}
 }
 async function save(){
  try{downloadBlob(await saveStandaloneV3File(sheet,current()),standaloneV3FileName(sheet));setNotice('Canvas V3 drawing saved.');}
  catch(e){setNotice(String(e));}
 }
 function exportNative(){
  try {
   const payload=exportStandaloneLegacyNativeFile(sheet,current());
   downloadBlob(new Blob([JSON.stringify(payload)],{type:'application/json'}),standaloneV3FileName(sheet).replace(/\.v3\.zip$/,'.pdfhub.cad.json'));
   setNotice('Native geometry exported. Save the drawing ZIP to keep engineering routes and settings.');
  } catch(e){setNotice(String(e));}
 }
 return <section className="flex min-h-0 flex-1 flex-col" aria-label="Standalone Engineering V3">
 <header className="flex shrink-0 flex-wrap items-center gap-2 border-b p-2 text-xs">
 <div className="mr-auto"><strong>{sheet.title}</strong> · Canvas V3 · {(sheet.width*25.4/72).toFixed(1)} × {(sheet.height*25.4/72).toFixed(1)} mm · 1:{sheet.calibration.scaleRatio} · {sheet.calibration.unit}</div>
 <button className={btn} onClick={()=>void save()}>Save CAD drawing</button>
 </header>
 <div role="toolbar" aria-label="Canvas views" className="flex shrink-0 flex-wrap items-center gap-2 border-b p-2 text-xs">
 <button className={btn} aria-pressed={view==='2d'} onClick={()=>setView('2d')}>2D Canvas</button>
 <button className={btn} aria-pressed={view==='3d'} onClick={()=>setView('3d')}>3D Canvas</button>
 <button className={btn} disabled={!selection.length} onClick={()=>{try{commit(convertStandaloneSelection(current(),selection));setNotice('Selected native paths copied as engineering routes.');}catch(e){setNotice(String(e));}}}>Convert selected CAD to engineering routes</button>
 <label>Auto Join (sheet mm) <input className={field} type="number" step="any" min="0" key={options.topology?.joinSheetMm??6} defaultValue={options.topology?.joinSheetMm??6} onBlur={e=>setJoin(e.target.value)}/></label>
 </div>
 <div className="min-h-0 flex-1" hidden={view!=='2d'}><div className="flex h-full min-h-0 flex-col"><SourceCadPreview preview={preview} editBackend={backend}/></div></div>
 {view==='3d'&&<section aria-label="3D Canvas model" className="min-h-0 flex-1 overflow-auto p-2">
  {!model.result.routes.length&&<p>Convert selected CAD objects to engineering routes to preview them in 3D.</p>}
  <Suspense fallback={<p role="status">Loading 3D Canvas…</p>}><V3ThreeD model={model}/></Suspense>
  <button className={btn} onClick={()=>void export3d()} disabled={!physical?.items.length||exporting3d}>Export native 3D PDF (U3D)</button>
  {!physical?.items.length&&<p className="text-xs">Physical 3D export needs complete model XYZ and actual pipe dimensions; drawing-space previews are not exported as physical geometry.</p>}
 </section>}
 <details className="shrink-0 overflow-auto border-t px-2 py-1 text-xs max-h-[30%]">
 <summary className="cursor-pointer font-semibold">Branches &amp; exports</summary>
 <div className="flex flex-wrap items-center gap-2 py-2">
 <label>Line tag <input className={field} value={tag} onChange={e=>setTag(e.target.value)}/></label>
 <label>Outside diameter (mm) <input className={field} min="0" step="any" type="number" value={od} onChange={e=>setOd(e.target.value)}/></label>
 <button className={btn} disabled={!selectedRoutes.length||(!tag.trim()&&!od.trim())} onClick={assignSelected}>Apply to selected routes</button>
 <label>Plane elevation (mm) <input className={field} step="any" type="number" key={options.spatial?.modelOrigin?.z??'unknown'} defaultValue={options.spatial?.modelOrigin?.z??''} onBlur={e=>setElevation(e.target.value)}/></label>
 <button className={btn} onClick={exportNative} title="Export native entities only as compatible JSON">Export native CAD JSON</button>
 <button className={btn} disabled={!model.result.routes.length} onClick={()=>exportCoordinates(false)}>Export coordinates TSV</button>
 <button className={btn} disabled={!model.result.routes.length} onClick={()=>exportCoordinates(true)}>Export partial XYZ / topology</button>
 <button className={btn} aria-expanded={showMto} onClick={()=>setShowMto(v=>!v)}>MTO</button>
 </div>
 {quantities&&<div className="pb-2">{quantities.items.length} components · {quantities.knownPipeLengthMm.toFixed(1)} mm known pipe length · {quantities.projectedPipeLengthMm.toFixed(1)} mm projected <button className={btn} onClick={()=>downloadBlob(new Blob([quantitiesCsv(quantities)],{type:'text/csv'}),'engineering-mto.csv')}>Export CSV</button></div>}
 </details>
 {notice&&<span className="px-2 py-1 text-xs" role="status">{notice}</span>}
 </section>;
}
