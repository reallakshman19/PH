import {downloadBlob} from '@/core/document/download';
import {noteV3ScopeChanged,noteV3ScopeOpened,noteV3ZipHandoff} from '@/core/engineering-v3/projectBackupState';
import {collectLegacyCadMigration} from '@/core/engineering-v3/legacyCadMigration';
import {readGuidedSourceCadPreview} from '@/adapters/pdf-renderer/openSourceCadPreview';
import {isDocumentMutationOwnerCurrent} from '@/core/session/mutationOwner';
import {findIsoDimensionSpans} from '@/core/engineering-v3/dimensions';
import {lazy,Suspense,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import type {PDFDocumentProxy,PDFPageProxy} from 'pdfjs-dist';
import {
  detectAndResolveGroupCycles,
  type RecognitionGroup,
  type SourceRegion,
} from '@/core/engineering-workspace/sourceRegions';
import {assertDocumentMutationOwner,type DocumentMutationOwner} from '@/core/session/mutationOwner';
import {useOcrStore} from '@/core/ocr/ocrStore';
import {projectRectWithAffineTransform} from '@/core/ocr/ocrViewportGeometry';
import {acquireRegion} from '@/core/engineering-v3/acquisition';
import {profileForRegion,type Box,type RegionProfile,type ScopedExclusionMask} from '@/core/engineering-v3/contracts';
import {createEditSession,dispatchEngineering,editedModel,undoEngineering,redoEngineering,type EngineeringCommand,type EditSession} from '@/core/engineering-v3/editing';
import {resolveRegionProfile} from '@/core/engineering-v3/regionProfile';
import {beginRegionGeneration,dispatchRegionBatch,dispatchRegionRecognition} from '@/core/engineering-v3/regionDispatcher';
import {deriveQuantities,quantitiesCsv,QuantityIndex} from '@/core/engineering-v3/quantities';
import type {RouteAttributes} from '@/core/engineering-v3/topology';
import type {ComponentKind} from '@/core/engineering-v3/components';
import {pointAt} from '@/core/engineering-v3/geometry';
import {sourceOfEngineeringRoute} from '@/core/engineering-v3/rasterAttribution';
import {loadProject,persistProject,restoreSessions,inheritEngineeringRegionPersistence,countEngineeringRegionConflicts,exportEngineeringRegionConflicts} from '@/core/engineering-v3/projectPersistence';
import {makeArchive,exportProjectZip,importProjectFile,isArchiveGeometryOmitted} from '@/core/engineering-v3/projectArchive';
import {editsForCadPreview,executeCadTransaction} from '@/core/cad-modeling/cadProjectEditsStore';
import {nativeEditsToRoutes,routeCadEdits} from '@/core/engineering-v3/nativeInterop';
import {buildMixedCopyCommand,buildMixedDeleteCommand,buildMixedTransformCommand,projectUnifiedCad} from '@/core/engineering-v3/unifiedCad';
import type {CadEditBackend} from '@/core/engineering-canvas/cadEditBackend';
import type {NativePathEntity} from '@/core/engineering-canvas/pathScene';
import {materializeNativePath} from '@/core/engineering-canvas/nativePaths';
import {transformNativePath} from '@/core/engineering-canvas/pathTransforms';
import {expandBounds,pathGeometryBounds} from '@/core/engineering-canvas/pathBounds';
import type {SourceScenePreview} from '@/core/cad-modeling/sourceSceneStore';
import {exportV3Coordinates} from '@/core/engineering-v3/coordinateExport';
import {fitPlanCalibration} from '@/core/scaled-plan/planCalibration';
import {engineeringSessions} from '@/core/engineering-v3/sharedProject';
import V3Viewport from './V3Viewport';
import {captureSchematicPages} from '@/core/schematic/schematicProjectStore';
import {currentPdfSourceBytes} from '@/core/engineering-workspace/store';
import {schematicInRegion} from '@/core/schematic/schematicProjectCodec';
import MaterialSchedulePanel from './MaterialSchedulePanel';
import {useEngineeringData} from '@/core/engineering-workspace/store';
import {contentFromOcrPage} from '@/core/engineering-canvas/ocrCanvasBridge';
import {scheduleFromCadTable,scheduleFromGuidedTable,type MaterialSchedule} from '@/core/engineering-v3/materialSchedule';
import {nearbyCallouts} from '@/core/engineering-v3/callouts';
const V3ThreeD=lazy(()=>import('./V3ThreeD'));
const V3NativeCad=lazy(()=>import('./V3NativeCad'));
const NativeExtrusionPanel=lazy(()=>import('../cad/NativeExtrusionPanel'));
const btn='rounded border px-2 py-1 disabled:opacity-50',field='rounded border px-2 py-1 dark:bg-slate-900';

const numeric=(s:string):number|undefined=>s.trim()&&Number.isFinite(Number(s))?Number(s):undefined;
function download(name:string,content:string,mime:string){const url=URL.createObjectURL(new Blob([content],{type:mime}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function initialProfileFor(region: SourceRegion, allRegions: readonly SourceRegion[], groups: readonly RecognitionGroup[]): RegionProfile {
  const resolved = resolveRegionProfile(region);
  const base = resolved.engineeringProfile ?? profileForRegion(region);
  const { edgesByPrimary } = detectAndResolveGroupCycles(allRegions, groups);
  const masks: ScopedExclusionMask[] = [];
  for (const edge of edgesByPrimary.get(region.id) ?? []) {
    if (edge.relationship !== 'exclusion') continue;
    const rel = allRegions.find(r => r.id === edge.regionId);
    if (rel && rel.pageNumber === region.pageNumber) {
      masks.push({ id: rel.id, rect: rel.rect, ...(edge.targets?.length ? { targets: edge.targets } : {}) });
    }
  }
  for (const r of allRegions) {
    if (r.id === region.id || r.pageNumber !== region.pageNumber) continue;
    if (r.recognition?.purpose === 'exclusion' && r.recognition.parentRegionId === region.id) {
      masks.push({ id: r.id, rect: r.rect });
    }
  }
  const excludedRects: Box[] = masks.map(m => m.rect);
  return {
    ...base,
    ...(masks.length ? { excludedMasks: masks, excludedRects } : {}),
  };
}

function profileSignature(p:RegionProfile):string{
  return JSON.stringify([p.purpose??null,p.view,p.sectionCutConfirmed??null,p.representation,p.scale,p.source,p.drafting??null,p.strokeFocus??null,p.connectBranches??null,p.schematicDashedSignals??null,p.recognizeFittings??null,p.excludedRects??null,p.excludedMasks??null]);
}

export default function EngineeringV3Workspace({document:pdf,page,owner,region,reference,autoRun=false,reprocess=false,nativeEntry,cameraKey,onLocateSourcePath,onBack,compactRecognition=false}:{document:PDFDocumentProxy;page:PDFPageProxy;owner:DocumentMutationOwner;region:SourceRegion;reference:ImageData;autoRun?:boolean;reprocess?:boolean;nativeEntry?:SourceScenePreview;cameraKey?:object;onLocateSourcePath?:(preview:SourceScenePreview,pathId:string)=>void;onBack?:()=>void;compactRecognition?:boolean}){
  const docId=owner.session.documentKey??region.id,revision=owner.session.activeRevisionId??docId;
  const engData=useEngineeringData();
  const sourceRegions=useMemo(()=>engData.regions??[],[engData.regions]);
  const recognitionGroups=useMemo(()=>engData.recognitionGroups??[],[engData.recognitionGroups]);
  const key=JSON.stringify([revision,region.id,region.rect]);
  const incomingProfile=useMemo(()=>initialProfileFor(region,sourceRegions,recognitionGroups),[region,sourceRegions,recognitionGroups]);
  const incomingSig=useMemo(()=>profileSignature(incomingProfile),[incomingProfile]);
  const [seenIncomingSig,setSeenIncomingSig]=useState(incomingSig);
  const [session,setSession]=useState(()=>engineeringSessions(docId).get(key));
  const [profile,setProfile]=useState<RegionProfile>(()=>{
    const saved=engineeringSessions(docId).get(key)?.present.base.profile;
    return !reprocess&&saved&&profileSignature(saved)===incomingSig?saved:incomingProfile;
  });
  if(seenIncomingSig!==incomingSig){
    setSeenIncomingSig(incomingSig);
    setProfile(incomingProfile);
  }
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[selected,setSelected]=useState<string[]>([]),[readOcr,setReadOcr]=useState(false);
  const [tab,setTab]=useState<'canvas'|'native'|'mto'|'3d'>(nativeEntry || (compactRecognition&&region.view==='unknown')?'native':'canvas');
  const [nativeRefresh,setNativeRefresh]=useState(0);
  const [extrusionOpen,setExtrusionOpen]=useState(false);
  const [chainTotal,setChainTotal]=useState(''),[slopeRatio,setSlopeRatio]=useState(''),[slopeDirection,setSlopeDirection]=useState<1|-1>(1),[slopeBasis,setSlopeBasis]=useState<'horizontal'|'centerline'>('horizontal');
  const [anchorX,setAnchorX]=useState(''),[anchorY,setAnchorY]=useState(''),[anchorZ,setAnchorZ]=useState('');
  const [storageNotice,setStorageNotice]=useState(''),[allRegions,setAllRegions]=useState(false),[projectTick,setProjectTick]=useState(0);
  const [conflicts,setConflicts]=useState<{documentId:string;count:number}>({documentId:'',count:0});
  const conflictCount=conflicts.documentId===docId?conflicts.count:0;
  const importInput=useRef<HTMLInputElement>(null);
  const publishedRoutes=useRef<Record<string,string>>({});
  const job=useRef<AbortController|null>(null);
  const corrected=useOcrStore(s=>s.correctedResult);
  const autoTriggered=useRef(false);
  const [readingTable,setReadingTable]=useState(false);
  const cadMigration=useRef<AbortController|null>(null);
  const tableJob=useRef<AbortController|null>(null);
  const updateSelection=useCallback((ids:readonly string[])=>setSelected(old=>old.length===ids.length&&old.every((id,i)=>id===ids[i])?old:[...ids]),[]);
  const model=useMemo(()=>session?editedModel(session.present):undefined,[session]);
  const assembly=model?.result.profile.view==='assembly-section';
  const [reviewDimensions,setReviewDimensions]=useState(false);
  const isoEvidence=useMemo(()=>reviewDimensions&&tab==='canvas'&&model?.result.profile.view==='isometric'
    ?findIsoDimensionSpans(model.result):[],[reviewDimensions,tab,model]);
  const quantities=useMemo(()=>{
    void projectTick;
    if(!model)return undefined;
    if(!allRegions)return deriveQuantities(model);
    const index=new QuantityIndex();
    for(const [k,s] of engineeringSessions(docId))if(k!==key&&s.present.base.acquired.input.documentId===docId&&s.present.base.acquired.input.revision===revision)index.update(k,editedModel(s.present));
    index.update(key,model);return index.summary();
  },[model,allRegions,key,docId,revision,projectTick]);
  const viewport=page.getViewport({scale:1});
  useEffect(()=>()=>{job.current?.abort();tableJob.current?.abort();cadMigration.current?.abort();},[]);
  useEffect(()=>{
    let live=true;
    void countEngineeringRegionConflicts(docId).then(count=>{if(live)setConflicts({documentId:docId,count});}).catch(()=>{});
    void loadProject(docId).then(project=>{
      if(!live||!project)return;
      restoreSessions(project,engineeringSessions(docId));
      const saved=engineeringSessions(docId).get(key);
      if(saved){
        setSession(current=>current??saved);
        if(!job.current&&!reprocess&&!autoRun&&profileSignature(saved.present.base.profile)===incomingSig){
          setProfile(saved.present.base.profile);
        }
      }
      setProjectTick(t=>t+1);
    }).catch(()=>{if(live)setStorageNotice('Local recovery unavailable. Project ZIP export remains available.');});
    return()=>{live=false;};
  },[key,docId,reprocess,autoRun,incomingSig]);
  useEffect(()=>{
    if(!session)return;
    engineeringSessions(docId).set(key,session);
    let live=true;
    void persistProject(docId,engineeringSessions(docId)).then(result=>{
      if(!live)return;
      if(result.alternatives){
        setStorageNotice('Concurrent Canvas edits retained separately. Export alternate edits to recover them.');
        void countEngineeringRegionConflicts(docId).then(count=>{if(live)setConflicts({documentId:docId,count});}).catch(()=>{if(live)setConflicts({documentId:docId,count:result.alternatives});});
      }else setStorageNotice('Saved locally');
    }).catch(()=>{if(live)setStorageNotice('Local save unavailable. Export a project ZIP to retain changes.');});
    return()=>{live=false;};
  },[key,session,docId]);
  async function saveAlternateEdits(){
    try{downloadBlob(await exportEngineeringRegionConflicts(docId),'engineering-v3-alternate-edits.zip');}
    catch(error){setNotice('Alternate edit export unavailable: '+String(error));}
  }
  async function saveZip(){
    try{
      if(session)engineeringSessions(docId).set(key,session);
      const recovered=await loadProject(docId).catch(()=>undefined);
      if(recovered)restoreSessions(recovered,engineeringSessions(docId));
      const archive=makeArchive(docId,engineeringSessions(docId));
      const blob=await exportProjectZip(archive);
      downloadBlob(blob,'engineering-v3-project.zip');
      noteV3ZipHandoff(archive);
    }catch(e){setNotice(String(e));}
  }
  async function importFile(file:File){
    try{
      const {archive,notes}=await importProjectFile(file);
      if(archive.documentId!==docId){
        // Do not silently align a different PDF's geometry to the current source.
        setNotice('This project belongs to another PDF. Open its source PDF to restore the drawing.');return;
      }
      const target=engineeringSessions(docId);
      for(const row of archive.regions)inheritEngineeringRegionPersistence(docId,row.key,target.get(row.key)?.present,row.document);
      restoreSessions(archive,target,true);
      for(const {key,document} of archive.regions)noteV3ScopeOpened(docId,key,document);
      const restored=engineeringSessions(docId).get(key);
      if(restored){setSession(restored);setProfile(restored.present.base.profile);setSelected([]);}
      setProjectTick(t=>t+1);
      void persistProject(docId,engineeringSessions(docId)).then(result=>{
        if(result.alternatives){setStorageNotice('Concurrent edits retained separately. Export alternate edits.');void countEngineeringRegionConflicts(docId).then(count=>setConflicts({documentId:docId,count})).catch(()=>setConflicts({documentId:docId,count:result.alternatives}));}
      }).catch(()=>setStorageNotice('Local save unavailable. Export a project ZIP.'));
      setNotice('Restored '+archive.regions.length+' regions. '+notes.join(' '));
    }catch(e){setNotice(String(e));}
  }
  function currentSession(){return engineeringSessions(docId).get(key)??session;}
  function commitSession(next:EditSession,track=true){
    const before=currentSession()?.present;
    inheritEngineeringRegionPersistence(docId,key,before,next.present);
    if(track)noteV3ScopeChanged(docId,key,before,next.present);
    engineeringSessions(docId).set(key,next);setSession(next);
  }
  function ensureSession(){
    const current=currentSession();if(current)return current;
    const adv=region.recognition?.advanced;
    const initialOptions={
      ...(adv?.mmPerPt!==undefined||adv?.isoAxes||adv?.modelOrigin
        ? {spatial:{...(adv.mmPerPt!==undefined?{mmPerPt:adv.mmPerPt}:{}),...(adv.isoAxes?{isoAxes:adv.isoAxes}:{}),...(adv.modelOrigin?{modelOrigin:adv.modelOrigin}:{})}}
        : {}),
      ...(adv?.joinSheetMm!==undefined?{topology:{joinSheetMm:adv.joinSheetMm}}:{}),
      ...(adv?.dimensionUnit?{dimensions:{unit:adv.dimensionUnit}}:{}),
      ...(profile.symbolTemplates?.length?{symbolTemplates:profile.symbolTemplates}:{}),
    };
    const resolved=resolveRegionProfile(region,{
      ...(profile.purpose?{purpose:profile.purpose}:{}),
      representation:profile.representation,
      source:profile.source,
    });
    const empty=createEditSession({acquired:{input:{documentId:docId,revision,region},paths:[],text:[],ocr:[],raster:[],notes:['Source not acquired']},profile,routes:[],remainingPathIds:[],notes:[]},initialOptions,{...resolved,engineeringProfile:profile});
    commitSession(empty,false);return empty;
  }
  function command(c:EngineeringCommand){
    try{const next=dispatchEngineering(ensureSession(),c);commitSession(next);setNotice('');}
    catch(e){setNotice(e instanceof Error?e.message:String(e));}
  }
  function step(direction:'undo'|'redo'){
    const current=currentSession();
    if(!current)return;
    const next=direction==='undo'?undoEngineering(current):redoEngineering(current);
    commitSession(next);
    setProfile(next.present.base.profile);
  }
  const projection=session?projectUnifiedCad(session.present):undefined;
  const editBackend:CadEditBackend={
    edits:projection?.edits??[],getEdits:()=>{const current=currentSession();return current?projectUnifiedCad(current.present).edits:[];},
    execute:(commands,intent)=>{const next=dispatchEngineering(ensureSession(),{type:'native-transaction',commands,intent});commitSession(next);},
    isProjectedRoute:id=>projection?.bindings.has(id)??false,
    step,canUndo:!!session?.past.length,canRedo:!!session?.future.length,
    initialSelection:selected.map(id=>projection?.bindings.has(id)?id:[...(projection?.bindings??[])].find(([,ids])=>ids.includes(id))?.[0]??id),onSelection:updateSelection,
  };
  async function importLegacyCad(){
    cadMigration.current?.abort();
    const ctl=new AbortController();
    cadMigration.current=ctl;
    try{
      const source=nativeEntry??await readGuidedSourceCadPreview(page,owner,region.rect,reference,ctl.signal);
      if(!source||ctl.signal.aborted||!isDocumentMutationOwnerCurrent(owner))return;
      const existing=editBackend.getEdits();
      const migrated=await collectLegacyCadMigration(source.scene,editsForCadPreview(owner),existing,ctl.signal);
      if(ctl.signal.aborted||!isDocumentMutationOwnerCurrent(owner))return;
      const latest=new Set(editBackend.getEdits().map(edit=>edit.pathId));
      const entries=migrated.edits.filter(edit=>!latest.has(edit.pathId));
      if(entries.length){
        commitSession(dispatchEngineering(ensureSession(),{type:'native-transaction',commands:entries.map(after=>({id:after.pathId,after}))}));
        setNativeRefresh(v=>v+1);
      }
      setTab('native');
      setNotice(entries.length+' matching CAD edits copied into V3. Existing V3 edits kept.');
    }catch(e){if(!ctl.signal.aborted)setNotice(String(e));}
    finally{if(cadMigration.current===ctl)cadMigration.current=null;}
  }
  function importNativeRoutes(){
    try{
      const current=currentSession();
      const entries=Object.values(current?.present.cadEdits??{});
      const routes=nativeEditsToRoutes(entries,region.pageNumber,region.rect);
      if(!routes.length){setNotice('No authored native linework in this region.');return;}
      command({type:'import-native',routes});setNotice('Imported '+routes.length+' native route segments. Original CAD objects retained.');
    }catch(e){setNotice(String(e));}
  }
  async function publishNativeRoutes(){
    if(!model)return;
    try{
      const routes=model.result.routes.filter(r=>selected.includes(r.id));
      if(!routes.length){setNotice('Select engineering routes to copy into Native CAD.');return;}
      const before=editsForCadPreview(owner),result=await routeCadEdits(routes,region.pageNumber,before,publishedRoutes.current);
      executeCadTransaction(owner,result.entries.map(after=>({id:after.pathId,before:before.find(e=>e.pathId===after.pathId),after})));
      publishedRoutes.current=result.mapping;
      setNotice('Copied '+result.entries.length+' routes into Native CAD. Original engineering routes retained.');
    }catch(e){setNotice(String(e));}
  }
  function installSchedules(schedules:readonly MaterialSchedule[]){
    const current=ensureSession(),map=new Map((current.present.options.materialSchedules??[]).map(s=>[s.id,s]));
    for(const schedule of schedules)if(schedule.rows.length)map.set(schedule.id,schedule);
    command({type:'options',options:{...current.present.options,materialSchedules:[...map.values()]}});
    setNotice(schedules.reduce((n,s)=>n+s.rows.length,0)+' material rows read. Original OCR results unchanged.');
  }
  function readCorrectedSchedule(){
    try{
      const ocr=corrected?.documentFingerprint===docId?corrected.pages.find(p=>p.pageIndex===page.pageNumber-1&&p.geometryProvenance==='pdf-user-space-v2'&&(!p.pageId||p.pageId===owner.session.pageGraph?.pages[page.pageNumber-1]?.pageId)):undefined;
      if(!ocr){setNotice('No corrected OCR table for this page. Select a saved material-table region or add rows.');return;}
      const content=contentFromOcrPage(ocr,docId,viewport.transform as [number,number,number,number,number,number],{x:0,y:0,width:viewport.width,height:viewport.height});
      installSchedules(content.flatMap((c,i)=>c.kind==='table'?[scheduleFromCadTable(c,'ocr/'+(c.source?.targetId??i),'Page '+page.pageNumber+' table '+(i+1))]:[]));
    }catch(e){setNotice(String(e));}
  }
  async function readMaterialRegion(id:string){
    const selected=sourceRegions.find(r=>r.id===id&&r.pageNumber===page.pageNumber);
    if(!selected)return;
    tableJob.current?.abort();const ctl=new AbortController();tableJob.current=ctl;setReadingTable(true);
    try{
      const {reviewGuidedOcrRegion}=await import('@/core/ocr/guidedRegionOcr');
      const read=await reviewGuidedOcrRegion({document:pdf,page,owner,region:{...selected,ocrProfile:'ruled-table'},signal:ctl.signal});
      ctl.signal.throwIfAborted();
      if(read.kind==='table'&&read.table)installSchedules([scheduleFromGuidedTable('region/'+id,selected.name,read.table,read.nativeByCell)]);
      else setNotice('No structured material table returned. Manual material rows remain available.');
    }catch(e){if(!ctl.signal.aborted)setNotice(String(e));}
    finally{if(tableJob.current===ctl){tableJob.current=null;setReadingTable(false);}}
  }
  async function run(showCanvas = false){
    job.current?.abort();const ctl=new AbortController();job.current=ctl;setBusy(true);setNotice('');
    const generation=beginRegionGeneration(region.id);
    try{
      const sessions = engineeringSessions(docId);
      if (!sessions.has(key) && typeof indexedDB !== 'undefined') {
        const recovered = await loadProject(docId);
        ctl.signal.throwIfAborted();
        assertDocumentMutationOwner(owner);
        if (recovered) restoreSessions(recovered, sessions);
      }
      const allRegions = [...sourceRegions.filter(r => r.id !== region.id), region];
      const {edgesByPrimary} = detectAndResolveGroupCycles(allRegions, recognitionGroups);
      const linked = new Set<string>();
      function collect(id: string) {
        for (const edge of edgesByPrimary.get(id) ?? []) {
          if (edge.relationship === 'exclusion' || linked.has(edge.regionId) || edge.regionId === region.id) continue;
          linked.add(edge.regionId);
          collect(edge.regionId);
        }
      }
      collect(region.id);
      const correctedPages = corrected?.documentFingerprint === docId
        ? new Map(corrected.pages.flatMap(p => {
          const index = p.pageIndex;
          if (index === undefined || p.geometryProvenance !== 'pdf-user-space-v2'
            || (p.pageId && p.pageId !== owner.session.pageGraph?.pages[index]?.pageId)) return [];
          return [[index + 1, p] as const];
        }))
        : undefined;
      const context = linked.size ? await dispatchRegionBatch({
        documentId: docId,
        revisionId: revision,
        selectedRegions: allRegions.filter(r => linked.has(r.id)),
        allRegions,
        groups: recognitionGroups,
        pagesByNumber: new Map([[page.pageNumber, page]]),
        ocrPagesByNumber: correctedPages,
        document: pdf,
        owner,
        signal: ctl.signal,
      }) : undefined;
      ctl.signal.throwIfAborted();
      assertDocumentMutationOwner(owner);
      const contextWarning = context?.errorsByRegion.size
        ? ` · ${context.errorsByRegion.size} linked region(s) could not be read` : '';
      const sourceSession = currentSession();
      const confirmCommit = () => {
        ctl.signal.throwIfAborted();
        assertDocumentMutationOwner(owner);
        if (currentSession() !== sourceSession) throw new Error('Kept newer engineering edits. Run recognition again to refresh the source.');
      };
      const prior=sourceSession?.present;
      const effectivePurpose=profile.view==='schematic'?'schematic':profile.purpose;
      const resolvedBase=resolveRegionProfile([profile.view,region.view].some(v=>v==='section'||v==='assembly-section')?{...region,view:profile.view}:region,{
        ...(effectivePurpose?{purpose:effectivePurpose}:{}),
        representation:profile.representation,
        source:profile.source,
      });
      const effectiveResolved={...resolvedBase,engineeringProfile:profile};
      if(!reprocess&&prior&&!prior.base.acquired.notes.includes('Source not acquired')&&!isArchiveGeometryOmitted(prior.base.acquired)&&prior.base.profile.source===profile.source&&!readOcr){
        const res=await dispatchRegionRecognition({
          documentId:docId,
          revisionId:revision,
          region,
          allRegions,
          groups:recognitionGroups,
          profile:effectiveResolved,
          page,
          document:pdf,
          owner,
          existingSession:sourceSession,
          acquiredOverride:prior.base.acquired,
          signal:ctl.signal,
          generation,
        }, context?.resultsByRegion);
        confirmCommit();
        if(res.stale||res.cancelled)return;
        if(res.session)commitSession(res.session);
        if(showCanvas || res.profile.primaryEngine==='assembly-section-v3'||res.profile.primaryEngine==='section-v3')
          setTab(res.profile.primaryEngine==='native-cad'?'native':'canvas');
        setNotice(res.profile.primaryEngine==='section-v3'?contextWarning.trim():(res.regionResult?.routes.length??0)+' reconstructed routes'+(res.profile.advisories?.length?' · '+res.profile.advisories[0]:'') + contextWarning);
        return;
      }
      const ocr=correctedPages?.get(page.pageNumber);
      let acquired=await acquireRegion(page,{documentId:docId,revision,region},profile,ocr,ctl.signal);
      if(readOcr){
        try{
          const {reviewGuidedOcrRegion}=await import('@/core/ocr/guidedRegionOcr');
          const read=await reviewGuidedOcrRegion({document:pdf,page,owner,region:{...region,ocrProfile:'clean-text'},signal:ctl.signal});
          if(read.kind==='text'){
            const anchors=read.words.map(w=>{const b=projectRectWithAffineTransform(w.bbox,viewport.transform as [number,number,number,number,number,number]);return {id:'ocr/'+w.id,text:w.text,x:b.x,y:b.y,width:b.width,height:b.height,fontSize:b.height,angleRad:0};});
            acquired={...acquired,text:[...acquired.text,...anchors.filter(a=>!acquired.text.some(t=>t.text===a.text&&Math.hypot(t.x-a.x,t.y-a.y)<2))]};
          }
        }catch(e){ctl.signal.throwIfAborted();acquired={...acquired,notes:[...acquired.notes,'OCR: '+String(e)]};}
      }
      const res=await dispatchRegionRecognition({
        documentId:docId,
        revisionId:revision,
        region,
        allRegions,
        groups:recognitionGroups,
        profile:effectiveResolved,
        ocrPage:ocr,
        page,
        document:pdf,
        owner,
        existingSession:sourceSession,
        acquiredOverride:acquired,
        signal:ctl.signal,
        generation,
      }, context?.resultsByRegion);
      confirmCommit();
      if(res.stale||res.cancelled)return;
      if(res.session){
        commitSession(res.session);
      }else if(res.regionResult){
        const current=currentSession();
        commitSession(current?dispatchEngineering(current,{type:'replace-reconstruction',result:res.regionResult,resolvedProfile:effectiveResolved}):createEditSession(res.regionResult,undefined,effectiveResolved));
      }
      const nativeFocus=(compactRecognition||showCanvas)&&res.profile.primaryEngine==='native-cad';
      setTab(res.profile.primaryEngine==='ocr-table'?'mto':nativeFocus?'native':'canvas');
      setNotice(nativeFocus
        ? (res.regionResult?.acquired.paths.length ? 'Native linework ready to edit.' : 'No native linework detected in the selected area.') + contextWarning
        : res.profile.primaryEngine==='section-v3'?contextWarning.trim():(res.regionResult?.routes.length??0)+' reconstructed routes'+(res.profile.advisories?.length?' · '+res.profile.advisories[0]:'') + contextWarning);
    }catch(e){if(!ctl.signal.aborted)setNotice(String(e));}
    finally{if(job.current===ctl){job.current=null;setBusy(false);}}
  }
  const runRef=useRef(run);
  useEffect(()=>{
    runRef.current=run;
  });
  useEffect(()=>{
    if(!autoRun||autoTriggered.current)return;
    autoTriggered.current=true;
    void runRef.current();
    return()=>{autoTriggered.current=false;};
  },[autoRun,incomingSig,reprocess]);
  const expandedSelection=[...new Set(selected.flatMap(id=>projection?.bindings.get(id)??[id]))];
  const route=model?.result.routes.find(r=>r.id===expandedSelection[0]),component=model?.components.find(c=>c.routeIds.length===1&&c.routeIds[0]===route?.id);
  const attrs=component?.attributes??{};
  const options=session?.present.options;
  const updateSpatial=(patch:NonNullable<typeof options>['spatial'])=>{if(options)command({type:'options',options:{...options,spatial:{...options.spatial,...patch}}});};
  const setAttribute=(name:keyof RouteAttributes,value:string)=>{if(route)command({type:'attributes',routeId:route.id,patch:{[name]:['boreMm','outsideDiameterMm','wallThicknessMm','endOutsideDiameterMm','endWallThicknessMm','bendRadiusMm'].includes(name)?numeric(value):value||undefined}});};
  const selectedIds=expandedSelection.filter(id=>model?.result.routes.some(r=>r.id===id));
  const selectedNative=selected.filter(id=>session?.present.cadEdits?.[id]?.native);
  const selectedRemaining=selected.filter(id=>model?.result.remainingPathIds.includes(id));
  const extrusionEntity=useMemo<NativePathEntity|undefined>(()=>{
    if(!projection||selected.length!==1)return undefined;
    const candidateId=selectedIds.length===1?selectedIds[0]:selectedNative.length===1?selectedNative[0]:undefined;
    if(!candidateId)return undefined;
    const edit=projection.edits.find(e=>e.pathId===candidateId||projection.bindings.get(e.pathId)?.includes(candidateId));
    if(!edit?.native||edit.native.content||edit.hidden)return undefined;
    try{
      let shape=materializeNativePath(edit.pathId,edit.native);
      if(edit.transform)shape=transformNativePath(shape,edit.transform);
      if(edit.x||edit.y)shape=transformNativePath(shape,[1,0,0,1,edit.x,edit.y]);
      const bounds=pathGeometryBounds(shape);
      if(!bounds)return undefined;
      return {shape,renderShape:shape,dx:0,dy:0,bounds:expandBounds(bounds,Math.max(.5,shape.strokeWidth)),order:edit.nativeOrder??0};
    }catch{return undefined;}
  },[projection,selected.length,selectedIds,selectedNative]);
  const [angle,setAngle]=useState('90'),[factor,setFactor]=useState('1.5'),[dx,setDx]=useState('10'),[dy,setDy]=useState('0');
  const [constructionDistance,setConstructionDistance]=useState('5'),[constructionEnd,setConstructionEnd]=useState<'start'|'end'>('end');
  const attribution=model?.result.rasterAttribution;
  const routeSource=route?sourceOfEngineeringRoute(route):undefined;
  return <section aria-label="Engineering V3 workspace" className="relative flex min-h-0 flex-1 flex-col overflow-auto p-2 text-xs gap-2">
    <div className="flex flex-wrap items-center gap-2">
      {onBack&&<button className={btn} onClick={onBack}>Back to Source Regions</button>}
      <strong>Engineering V3 · {region.name} · Page {region.pageNumber}</strong>
    </div>
    <div className="flex flex-wrap items-start gap-2" role="group" aria-label="Canvas project tools">
      <button type="button" className={btn+' font-semibold'} onClick={()=>void run(true)} disabled={busy}>Convert to Canvas</button>
      <button className={btn} onClick={()=>void saveZip()}>Save V3 project ZIP</button>
       {conflictCount>0&&<button className={btn} onClick={()=>void saveAlternateEdits()}>Export alternate edits ({conflictCount})</button>}
      <details className="rounded border">
        <summary className="cursor-pointer px-2 py-1 font-medium">Project tools</summary>
        <div className="flex flex-wrap gap-1 border-t p-1">
          <button className={btn} onClick={()=>importInput.current?.click()}>Open V3 project</button>
          <button className={btn} onClick={()=>void importLegacyCad()}>Import existing CAD edits</button>
        </div>
      </details>
      {(tab==='native'||!model||model.result.profile.view==='section')&&<div className="flex flex-wrap gap-1" role="group" aria-label="Project edit history">
        <button className={btn} onClick={()=>step('undo')}>Undo project edit</button>
        <button className={btn} onClick={()=>step('redo')}>Redo project edit</button>
      </div>}
      <input ref={importInput} type="file" accept=".zip,.json" hidden onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void importFile(f);}}/>
      {busy&&<button className={btn} onClick={()=>job.current?.abort()}>Cancel</button>}
      <span role="status">{storageNotice}</span>
    </div>
    <details open={!compactRecognition||undefined} className="rounded border p-2">
      <summary className="cursor-pointer font-semibold">Recognition settings</summary>
    <div className="flex flex-wrap gap-2 items-end border rounded p-2">
      <label>Purpose <select aria-label="Purpose" className={field} value={profile.purpose??'unknown'} onChange={e=>{
        const purpose=e.target.value as NonNullable<RegionProfile['purpose']>;
        setProfile({...profile,purpose,...(purpose==='schematic'?{view:'schematic'}:profile.view==='schematic'?{view:'plan'}:{})});
      }}>
        {([
          ['piping','Piping'],
          ['schematic','P&ID / PEFS'],
          ['mixed','Mixed'],
          ['general-cad','General CAD'],
          ['unknown','Unknown (General CAD fallback)'],
          ['structural','Structural'],
          ['equipment','Equipment'],
          ['material-table','Material table'],
          ['text-notes','Text notes'],
          ['drawing-metadata','Drawing metadata'],
        ] as const).map(([v,l])=><option key={v} value={v}>{l}</option>)}
      </select></label>
      <label>View <select className={field} value={profile.view} onChange={e=>setProfile({...profile,view:e.target.value as RegionProfile['view'],...(e.target.value==='schematic'?{purpose:'schematic'}:profile.purpose==='unknown'||profile.purpose==='general-cad'||profile.purpose==='schematic'?{purpose:'piping'}:{})})}>{['isometric','plan','elevation','schematic','assembly-section','section'].map(v=><option key={v} value={v}>{v==='schematic'?'P&ID / PEFS':v==='section'?'Pipe Cross-Section':v==='assembly-section'?'Assembly Section':v}</option>)}</select></label>
      {profile.view==='schematic'&&<label><input type="checkbox" checked={!!profile.schematicDashedSignals} onChange={e=>setProfile({...profile,schematicDashedSignals:e.target.checked})}/> Interpret dashed links as signals</label>}
      <label>Representation <select className={field} value={profile.representation} onChange={e=>setProfile({...profile,representation:e.target.value as RegionProfile['representation']})}>{[['centerline','Centerline'],['pipe-od','Pipe OD'],['thick-line','Thick line'],['mixed','Mixed']].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label>Scale <select className={field} value={profile.scale} onChange={e=>setProfile({...profile,scale:e.target.value as RegionProfile['scale']})}>{['nts','scaled','dimension-driven','unknown'].map(v=><option key={v}>{v}</option>)}</select></label>
      <label>Source <select className={field} value={profile.source} onChange={e=>setProfile({...profile,source:e.target.value as RegionProfile['source']})}>{['auto','native','raster','hybrid'].map(v=><option key={v}>{v}</option>)}</select></label>
      <label><input type="checkbox" checked={profile.drafting!=='include'} onChange={e=>setProfile({...profile,drafting:e.target.checked?'separate':'include'})}/> Separate drafting lines</label>
      <label><input type="checkbox" checked={profile.strokeFocus==='all'} onChange={e=>setProfile({...profile,strokeFocus:e.target.checked?'all':'auto'})}/> All stroke families</label>
      <label><input type="checkbox" checked={profile.connectBranches!==false} onChange={e=>setProfile({...profile,connectBranches:e.target.checked})}/> Connect unique terminal branches</label>
      <label><input type="checkbox" checked={profile.recognizeFittings!==false} onChange={e=>setProfile({...profile,recognizeFittings:e.target.checked})}/> Recognize fittings</label>
      <label><input type="checkbox" checked={readOcr} onChange={e=>setReadOcr(e.target.checked)}/> Read region text with existing OCR</label>
      <button className={btn+' font-semibold'} onClick={()=>void run()} disabled={busy}>{session?'Reconstruct again':'Reconstruct'}</button>
      {(profile.purpose==='unknown'||profile.purpose==='general-cad')&&<span>General CAD purpose retains source shapes without pipe reconstruction; select Piping or P&amp;ID / PEFS to reconstruct routes.</span>}
    </div>
    </details>
    {notice&&<p role="status">{notice}</p>}
    <div className="flex flex-wrap gap-1 items-center" role="group" aria-label="Canvas workspace tools">
      {([['canvas',model?.result.profile.view==='section'?'Section results':assembly?'Assembly linework':'Engineering routes'],['native','Native CAD'],['mto','MTO'],['3d','3D']] as const).filter(([t])=>(!assembly&&model?.result.profile.view!=='section')||t==='canvas'||t==='native').map(([t,label])=><button className={btn+' aria-pressed:bg-sky-100 aria-pressed:text-slate-900'} key={t} aria-pressed={tab===t} onClick={()=>setTab(t)}>{label}</button>)}
    </div>
    {tab==='native'&&editBackend&&<Suspense fallback={<p>Loading native CAD…</p>}><V3NativeCad key={nativeRefresh} page={page} owner={owner} region={region} reference={reference} backend={editBackend} nativeEntry={nativeEntry} cameraKey={cameraKey} startEditing={compactRecognition} onLocateSourcePath={onLocateSourcePath}/></Suspense>}
    {!model&&compactRecognition&&busy&&<p role="status">Reconstructing the selected area…</p>}
    {tab!=='native'&&!model&&!compactRecognition&&<p>Reconstruct this region to display engineering routes, quantities and 3D.</p>}
    {model&&session&&<p data-testid="v3-engine-used" data-view={model.result.profile.view} data-representation={model.result.profile.representation}>
      Engine used: {model.result.profile.view==='section'?'Pipe cross-section':session.present.resolvedProfile?.primaryEngine??'not recorded'}
      {model.result.profile.view!=='section'&&` · ${model.result.profile.view} · ${model.result.profile.representation}`}
    </p>}
    {model?.result.profile.view==='section'&&tab!=='native'&&<section aria-label="Pipe cross-section results" className="rounded border p-2">
      <p>{model.result.notes.at(-1)}</p>
      {model.result.section?.candidates?.length ? <ul>{model.result.section.candidates.map(c=><li key={c.id}>
        Outer radius {c.outer.radiusPt.toFixed(3)} pt · Inner radius {c.inner.radiusPt.toFixed(3)} pt
      </li>)}</ul>:null}
      <p>Sheet points only. No pipe lengths, quantities or 3D coordinates are inferred.</p>
    </section>}
    {assembly&&model&&tab==='canvas'&&<section aria-label="Assembly section evidence" className="rounded border p-2">
      <p>Editable 2D linework. Pipe walls, component quantities and XYZ are not inferred from this view.</p>
      {model.dimensions.length>0&&<details><summary>Printed dimension evidence ({model.dimensions.length})</summary>
        <ul>{model.dimensions.map(d=><li key={d.id}>{d.valueMm} mm (printed evidence)</li>)}</ul>
      </details>}
    </section>}
    {model&&session&&tab!=='native'&&model.result.profile.view!=='section'&&<>
      <div className="flex flex-wrap gap-2 items-start">
        <div className="flex flex-wrap gap-1 items-center" role="group" aria-label="Engineering edit history">
          <button className={btn} onClick={()=>step('undo')}>Undo</button>
          <button className={btn} onClick={()=>step('redo')}>Redo</button>
        </div>
        <details className="rounded border">
          <summary className="cursor-pointer px-2 py-1 font-medium">Exchange and export</summary>
          <div className="flex flex-wrap gap-1 border-t p-1">
            <button className={btn} onClick={importNativeRoutes}>Import authored CAD routes</button><button className={btn} onClick={()=>void publishNativeRoutes()}>Export selected to legacy CAD</button>{!assembly&&<><button className={btn} onClick={()=>{const output=exportV3Coordinates(model);download('engineering-v3-coordinates.tsv',output.tsv,'text/tab-separated-values');setNotice(output.rows.length+' coordinate rows exported; '+output.missing.length+' routes have incomplete XYZ.');}}>Export coordinates TSV</button><button className={btn} onClick={()=>download('engineering-v3-coordinates.json',JSON.stringify(exportV3Coordinates(model),null,2),'application/json')}>Export partial XYZ / topology</button></>}
          </div>
        </details>
        <span className="py-1">{model.result.routes.length} {assembly?'2D segments':('routes · '+model.components.length+' components')}</span>
      </div>
      {attribution&&attribution.rasterCandidates>0&&<p aria-label="Geometry sources" className="rounded border p-2">
        Native candidates: {attribution.nativeCandidates} · Raster candidates: {attribution.rasterCandidates} ·
        Covered by native: {attribution.coveredRasterCandidates} · Uncovered portions kept: {attribution.trimmedRasterCandidates} ·
        Retained raster candidates: {attribution.retainedRasterCandidates}
        {attribution.ambiguousRasterCandidates>0&&<> ({attribution.ambiguousRasterCandidates} compound overlaps to inspect)</>}
      </p>}
      <details className="rounded border p-2">
        <summary className="cursor-pointer font-medium">Scale and alignment</summary>
        <div className="mt-2 flex flex-wrap items-center gap-2">
        {region.calibration&&<button className={btn} onClick={()=>{try{const fit=fitPlanCalibration(region.rect,...region.calibration!);command({type:'calibrate',mmPerPt:fit.mmPerPoint});setNotice('Existing printed-dimension calibration applied.');}catch(e){setNotice(String(e));}}}>Use saved plan calibration</button>}
        <label>Scale mm/pt <input className={field+' w-24'} type="number" min="0" key={options?.spatial?.mmPerPt} defaultValue={options?.spatial?.mmPerPt??''} onBlur={e=>command({type:'calibrate',mmPerPt:numeric(e.target.value)})}/></label>
        {!assembly&&<><label>Auto Join (sheet mm) <input type="number" className={field+' w-20'} defaultValue={options?.topology?.joinSheetMm??6} onBlur={e=>{if(options)command({type:'options',options:{...options,topology:{...options.topology,joinSheetMm:numeric(e.target.value)}}});}}/></label>
        <label>Plane depth / level mm <input type="number" className={field+' w-24'} key={model.result.profile.view} defaultValue={model.result.profile.view==='plan'?options?.spatial?.modelOrigin?.z??'':options?.spatial?.modelOrigin?.y??''} onBlur={e=>updateSpatial({modelOrigin:{...options?.spatial?.modelOrigin,[model.result.profile.view==='plan'?'z':'y']:numeric(e.target.value)}})}/></label></>}
        {model.result.profile.view==='isometric'&&<button className={btn} onClick={()=>updateSpatial({isoAxes:{x:{x:Math.sqrt(3)/2,y:.5},y:{x:-Math.sqrt(3)/2,y:.5},z:{x:0,y:-1}}})}>Use standard ISO axes</button>}
      </div>
      </details>
      {tab==='canvas'&&model.result.profile.view==='isometric'&&<details className="rounded border p-2" onToggle={event=>setReviewDimensions(event.currentTarget.open)}>
        <summary>Review printed dimension evidence</summary>
        {reviewDimensions&&<>
          <p>Labels and witness lines as drawn. This review does not assign a pipe length or change coordinates.</p>
          {isoEvidence.length?<ul aria-label="Observed ISO dimensions">
            {isoEvidence.map(span=><li key={span.id}><strong>{span.printedText}</strong> · {span.baselineSegmentIds.length} baseline segments · two observed witnesses</li>)}
          </ul>:<p>No unambiguous contiguous baseline and witness combination was found in this region.</p>}
        </>}
      </details>}
      {tab==='canvas'&&<div className="flex flex-wrap lg:flex-nowrap gap-2 min-h-[450px]">
        <V3Viewport
          routes={model.result.routes.filter(r=>!session.present.hiddenRoutes?.includes(r.id))}
          nativeEdits={Object.values(session.present.cadEdits??{})}
          remainingPaths={model.result.acquired.paths}
          remainingPathIds={model.result.remainingPathIds}
          region={region.rect}
          reference={reference}
          pageWidth={viewport.width}
          pageHeight={viewport.height}
          selected={[...new Set([...selectedIds,...selectedNative,...selectedRemaining])]}
          mmPerPt={options?.spatial?.mmPerPt}
          onSelect={(id,add)=>setSelected(old=>!id?[]:add?old.includes(id)?old.filter(x=>x!==id):[...old,id]:[id])}
          onMove={delta=>{
            const current=currentSession();
            if(!current)return;
            const cmd=buildMixedTransformCommand(current.present,selectedIds,selectedNative,{delta,connected:true});
            if(cmd)command(cmd);
          }}
          onDraw={(a,b)=>{
            const id='manual/'+crypto.randomUUID();
            command({type:'add',route:{id,kind:'centerline',sourceIds:[],curve:{kind:'line',line:{a,b}}}});
            setSelected([id]);
          }}
          onLocate={onLocateSourcePath?(sourcePathId)=>{
            const sourcePaths=model.result.acquired.paths.flatMap(p=>{
              const bounds=pathGeometryBounds(p);
              return bounds?[{...p,bounds}]:[];
            });
            const preview:SourceScenePreview={id:'v3-locate-'+region.id,owner,independentPage:true,reference,scene:{pageNumber:page.pageNumber,width:viewport.width,height:viewport.height,region:region.rect,paths:sourcePaths,outside:0,imageOps:0,clipOps:0,layers:[]},verifiedPathHashes:new Map(),withheldEdits:0};
            onLocateSourcePath(preview,sourcePathId);
          }:undefined}
          onApplyCalibration={(mmPerPt)=>{command({type:'calibrate',mmPerPt});setNotice(`Calibrated scale to ${mmPerPt.toFixed(4)} mm/pt.`);}}
        />
        <aside className="w-full lg:w-64 shrink-0 border rounded p-2 space-y-2">
          <label>Route <select className={field+' w-full'} value={route?.id??''} onChange={e=>setSelected(e.target.value?[e.target.value]:[])}><option value="">Select route</option>{model.result.routes.map((r,i)=><option key={r.id} value={r.id}>{i+1} · {r.kind}</option>)}</select></label>
          {selectedNative.length>0&&<div className="space-y-1"><p>{selectedNative.length} native CAD entities selected.</p><button className={btn} onClick={()=>setTab('native')}>Edit native geometry / content</button><button className={btn} onClick={()=>{const current=currentSession();if(!current)return;const cmd=buildMixedDeleteCommand(current.present,[],selectedNative);if(cmd)command(cmd);}}>Delete selected CAD</button></div>}
          {extrusionEntity&&<button type="button" className={btn} onClick={()=>setExtrusionOpen(true)}>Extrude selected profile in 3D</button>}
          {selectedNative.length>0&&!route&&<div className="flex flex-wrap gap-1 border-t pt-1">
            <label>Angle <input className={field+' w-16'} type="number" value={angle} onChange={e=>setAngle(e.target.value)}/></label>
            <button className={btn} onClick={()=>{const current=currentSession();if(!current||!extrusionEntity)return;const pivot={x:extrusionEntity.bounds.x+extrusionEntity.bounds.width/2,y:extrusionEntity.bounds.y+extrusionEntity.bounds.height/2};const cmd=buildMixedTransformCommand(current.present,[],selectedNative,{pivot,degrees:numeric(angle)});if(cmd)command(cmd);}}>Rotate</button>
            <label>ΔX <input className={field+' w-16'} type="number" value={dx} onChange={e=>setDx(e.target.value)}/></label>
            <label>ΔY <input className={field+' w-16'} type="number" value={dy} onChange={e=>setDy(e.target.value)}/></label>
            <button className={btn} onClick={()=>{const current=currentSession();if(!current)return;const cmd=buildMixedTransformCommand(current.present,[],selectedNative,{delta:{x:numeric(dx)??0,y:numeric(dy)??0}});if(cmd)command(cmd);}}>Move</button>
            <button className={btn} onClick={()=>{const current=currentSession();if(!current)return;void buildMixedCopyCommand(current.present,[],selectedNative,{x:numeric(dx)??0,y:numeric(dy)??0}).then(cmd=>{if(cmd)command(cmd);});}}>Copy</button>
            <button className={btn} onClick={()=>{const current=currentSession();if(!current)return;const cmd=buildMixedDeleteCommand(current.present,[],selectedNative);if(cmd)command(cmd);}}>Delete</button>
          </div>}
          {route&&<div key={route.id} className="space-y-1">
            <p aria-label="Route source">Geometry: {routeSource==='raster'?'Raster trace':routeSource==='authored'?'Drawn in Canvas':routeSource==='mixed'?'Mixed native and traced geometry':'Native PDF geometry'}</p>
            {model.schematic&&<label>Logical link <select className={field} value={options?.schematicKinds?.[route.id]??route.schematicKind??'unknown'} onChange={e=>{if(options)command({type:'options',options:{...options,schematicKinds:{...options.schematicKinds,[route.id]:e.target.value as 'process'|'signal'|'unknown'}}});}}><option>process</option><option>signal</option><option>unknown</option></select></label>}
            {!assembly&&<label>Length mm <input className={field+' w-full'} type="number" key={model.associated.lengths[route.id]??''} defaultValue={model.associated.lengths[route.id]??''} onBlur={e=>command({type:'length',routeId:route.id,lengthMm:numeric(e.target.value)})}/></label>}
            {!assembly&&!model.schematic&&<details className="rounded border p-1"><summary className="cursor-pointer font-medium">Dimensions and slopes</summary><div className="mt-1 space-y-1"><label>Written chain total mm <input className={field+' w-20'} value={chainTotal} onChange={e=>setChainTotal(e.target.value)}/></label><button className={btn} onClick={()=>{const total=numeric(chainTotal);if(options&&total&&selectedIds.length>1)command({type:'options',options:{...options,lengthChains:[...(options.lengthChains??[]),{id:crypto.randomUUID(),routeIds:selectedIds,totalMm:total}]}});}}>Associate selected chain</button>{options?.lengthChains?.map(c=><div key={c.id}>{c.totalMm} mm / {c.routeIds.length} spans <button className={btn} onClick={()=>command({type:'options',options:{...options,lengthChains:options.lengthChains?.filter(x=>x.id!==c.id)}})}>Remove</button></div>)}{model.chainNotes.map((n,i)=><p key={i}>{n}</p>)}
            <label>Slope rise / run <input className={field+' w-20'} value={slopeRatio} onChange={e=>setSlopeRatio(e.target.value)}/></label><select className={field} value="" onChange={e=>{const s=model.slopes.find(s=>s.id===e.target.value);if(s)setSlopeRatio(String(s.ratio));}}><option value="">Printed slope</option>{model.slopes.map(s=><option key={s.id} value={s.id}>{s.text}</option>)}</select><select className={field} value={slopeDirection} onChange={e=>setSlopeDirection(e.target.value==='-1'?-1:1)}><option value={1}>Rises start → end</option><option value={-1}>Falls start → end</option></select><select className={field} value={slopeBasis} onChange={e=>setSlopeBasis(e.target.value as 'horizontal'|'centerline')}><option value="horizontal">Written horizontal run</option><option value="centerline">Written centerline length</option></select><button className={btn} onClick={()=>{const ratio=numeric(slopeRatio);if(options&&ratio!==undefined&&ratio>=0)command({type:'options',options:{...options,slopeConstraints:{...options.slopeConstraints,[route.id]:{routeId:route.id,ratio,direction:slopeDirection,lengthBasis:slopeBasis}}}});}}>Apply slope</button><button className={btn} onClick={()=>{if(options){const next={...options.slopeConstraints};delete next[route.id];command({type:'options',options:{...options,slopeConstraints:next}});}}}>Clear slope</button>{component&&model.physicalElbows[component.id]&&<p>Physical elbow: {(model.physicalElbows[component.id].angleRad*180/Math.PI).toFixed(1)}° · R {model.physicalElbows[component.id].radiusMm.toFixed(2)} mm</p>}</div></details>}
            {!assembly&&<details className="rounded border p-1">
              <summary className="cursor-pointer font-medium">Component properties</summary>
              {(['physicalId','lineTag','boreMm','outsideDiameterMm','wallThicknessMm','endOutsideDiameterMm','endWallThicknessMm','bendRadiusMm','material','rating'] as const).map(n=><label key={n} className="block">{n==='physicalId'?'Physical component ID (same ID in other views)':n}<input className={field+' w-full'} key={String(attrs[n]??'')} defaultValue={attrs[n]??''} onBlur={e=>setAttribute(n,e.target.value)}/></label>)}
            {component&&<label>Component <select className={field} value={component.kind} onChange={e=>command({type:'component',componentId:component.id,kind:e.target.value as ComponentKind})}>{['pipe','elbow','tee','reducer','flange','valve','support','gasket','bolt','instrument','other','unknown'].map(v=><option key={v}>{v}</option>)}</select></label>}
            {component&&model.materialLinks[component.id]&&<button className={btn} onClick={()=>command({type:'clear-material-link',componentId:component.id})}>Clear material association</button>}
            {component&&component.nodeIds.some(nid=>model.coordinateAssociations.some(a=>a.nodeId===nid))&&<button className={btn} onClick={()=>{for(const nid of component.nodeIds)command({type:'clear-coordinate-link',targetId:nid});}}>Clear coordinate association</button>}

            </details>}
            <details className="rounded border p-1">
              <summary className="cursor-pointer font-medium">Edit route geometry</summary>
            <div className="flex flex-wrap gap-1"><label>Angle <input className={field+' w-16'} type="number" value={angle} onChange={e=>setAngle(e.target.value)}/></label><button className={btn} onClick={()=>{const current=currentSession();if(!current)return;const cmd=buildMixedTransformCommand(current.present,selectedIds,selectedNative,{pivot:pointAt(route.curve,0),degrees:numeric(angle),connected:true});if(cmd)command(cmd);}}>Rotate</button><label>Scale <input className={field+' w-16'} type="number" value={factor} onChange={e=>setFactor(e.target.value)}/></label><button className={btn} onClick={()=>{const current=currentSession();if(!current)return;const cmd=buildMixedTransformCommand(current.present,selectedIds,selectedNative,{pivot:pointAt(route.curve,0),factor:numeric(factor),connected:true});if(cmd)command(cmd);}}>Scale</button>{(['x','y'] as const).map(axis=><button key={axis} className={btn} onClick={()=>{const current=currentSession();if(!current)return;const cmd=buildMixedTransformCommand(current.present,selectedIds,selectedNative,{pivot:pointAt(route.curve,0),mirror:axis,connected:true});if(cmd)command(cmd);}}>Mirror {axis.toUpperCase()}</button>)}<label>ΔX <input className={field+' w-16'} type="number" value={dx} onChange={e=>setDx(e.target.value)}/></label><label>ΔY <input className={field+' w-16'} type="number" value={dy} onChange={e=>setDy(e.target.value)}/></label><button className={btn} onClick={()=>{const current=currentSession();if(!current)return;const cmd=buildMixedTransformCommand(current.present,selectedIds,selectedNative,{delta:{x:numeric(dx)??0,y:numeric(dy)??0},connected:true});if(cmd)command(cmd);}}>Move</button><button className={btn} onClick={()=>{const current=currentSession();if(!current)return;void buildMixedCopyCommand(current.present,selectedIds,selectedNative,{x:numeric(dx)??0,y:numeric(dy)??0}).then(cmd=>{if(cmd)command(cmd);});}}>Copy</button></div><div className="flex flex-wrap gap-1"><button className={btn} onClick={()=>command({type:'split',routeId:route.id,t:.5})}>Split midpoint</button><button className={btn} onClick={()=>{const current=currentSession();if(!current)return;const cmd=buildMixedTransformCommand(current.present,selectedIds,selectedNative,{pivot:pointAt(route.curve,0),degrees:90,connected:true});if(cmd)command(cmd);}}>Rotate 90°</button><button className={btn} onClick={()=>{const current=currentSession();if(!current)return;const cmd=buildMixedDeleteCommand(current.present,selectedIds,selectedNative);if(cmd)command(cmd);}}>Delete</button>{selectedIds.length===2&&<button className={btn} onClick={()=>command({type:'merge',routeIds:[selectedIds[0],selectedIds[1]]})}>Merge</button>}</div>
            <div className="flex flex-wrap gap-1">
              <label>Distance/radius (pt) <input className={field+' w-16'} type="number" value={constructionDistance} onChange={e=>setConstructionDistance(e.target.value)}/></label>
              {(['offset','fillet','chamfer'] as const).map(kind=><button className={btn} key={kind} onClick={()=>command({type:'construct',routeIds:selectedIds,operation:{kind,distancePt:numeric(constructionDistance)??0}})}>{kind}</button>)}
              <label>End <select className={field} value={constructionEnd} onChange={e=>setConstructionEnd(e.target.value as 'start'|'end')}><option>start</option><option>end</option></select></label>
              <button className={btn} onClick={()=>command({type:'construct',routeIds:selectedIds,operation:{kind:'resize',end:constructionEnd,distancePt:numeric(constructionDistance)??0}})}>Resize</button>
              {(['trim','extend'] as const).map(kind=><button className={btn} key={kind} onClick={()=>command({type:'construct',routeIds:selectedIds,operation:{kind,end:constructionEnd}})}>{kind} to boundary</button>)}
            </div>
            </details>
            {!assembly&&<details className="rounded border p-1"><summary className="cursor-pointer font-medium">XYZ anchors</summary><div className="flex flex-wrap gap-1"><label>E / X <input className={field+' w-20'} value={anchorX} onChange={e=>setAnchorX(e.target.value)}/></label><label>N / Y <input className={field+' w-20'} value={anchorY} onChange={e=>setAnchorY(e.target.value)}/></label><label>EL / Z <input className={field+' w-20'} value={anchorZ} onChange={e=>setAnchorZ(e.target.value)}/></label></div>
            {model.topology.graph.nodes.filter(n=>n.ports.some(p=>p.routeId===route.id)).map(n=><div key={n.id}>Node ({n.point.x.toFixed(1)}, {n.point.y.toFixed(1)}) <button className={btn} onClick={()=>{if(options)command({type:'options',options:{...options,anchors:{...options.anchors,[n.id]:{x:0,y:0,z:0}}}});}}>Set local XYZ origin</button><button className={btn} onClick={()=>{if(options)command({type:'options',options:{...options,anchors:{...options.anchors,[n.id]:{x:numeric(anchorX),y:numeric(anchorY),z:numeric(anchorZ)}}}});}}>Set E/N/EL anchor</button>{model.callouts.length>0&&<select className={field+' w-full'} value="" onChange={e=>{const callout=model.callouts.find(c=>c.id===e.target.value);if(options&&callout)command({type:'options',options:{...options,anchors:{...options.anchors,[n.id]:{...options.anchors?.[n.id],...callout.coordinates}}}});}}><option value="">Associate printed coordinate</option>{nearbyCallouts(model.callouts,n.point).map(c=><option key={c.id} value={c.id}>{c.text}</option>)}</select>}</div>)}</details>}
          </div>}
          {!assembly&&model.topology.branchCandidates.length>0&&<details className="rounded border p-1">
            <summary className="cursor-pointer font-medium">Review branch connections ({model.topology.branchCandidates.length})</summary>
            {model.topology.branchCandidates.map((b,i)=><button className={btn+' block'} key={b.id} onClick={()=>command({type:'connect-branch',candidate:b})}>Connect branch {i+1}</button>)}
          </details>}
          {!assembly&&<p>{model.topology.joins.length} sheet-gap connections</p>}
          {model.topology.warnings?.map(message=><p key={message} role="status">{message}</p>)}
        </aside>
      </div>}
      {tab==='mto'&&model.schematic&&<section className="border rounded p-2 space-y-2"><strong>Logical schematic network</strong><p>{model.schematic.graph.links.length} links · {model.schematic.processGroups.length} process groups · {model.schematic.signalGroups.length} signal groups · {model.schematic.unclassified.length} unclassified routes</p><button className={btn} onClick={()=>download('engineering-schematic.json',JSON.stringify(model.schematic,null,2),'application/json')}>Export schematic graph</button><button className={btn} onClick={()=>{const prior=captureSchematicPages(currentPdfSourceBytes())?.find(p=>p.pageNumber===page.pageNumber);if(prior&&options)command({type:'options',options:{...options,schematicLegacy:schematicInRegion(prior.graph,region.rect)}});else setNotice('No existing schematic for this page.');}}>Import existing schematic</button><table className="w-full text-left"><thead><tr><th>Kind</th><th>Tag</th><th>Ports</th></tr></thead><tbody>{model.schematic.devices.map(d=><tr key={d.id}><td>{d.kind}</td><td>{d.label}</td><td>{d.portNodeIds.length}</td></tr>)}</tbody></table><details><summary>Unassociated tags ({model.schematic.unassociatedLabels.length})</summary>{model.schematic.unassociatedLabels.map(t=><p key={t.id}>{t.text}</p>)}</details></section>}
      {tab==='mto'&&quantities&&!model.schematic&&<div className="overflow-auto space-y-2"><label><input type="checkbox" checked={allRegions} onChange={e=>setAllRegions(e.target.checked)}/> All saved regions (shared physical IDs consolidated)</label><button className={btn} onClick={()=>download('engineering-v3-mto.csv',quantitiesCsv(quantities),'text/csv')}>Export CSV</button><p>Known pipe length {quantities.knownPipeLengthMm.toFixed(1)} mm · Projected {quantities.projectedPipeLengthMm.toFixed(1)} mm · Unknown {quantities.unknownPipeLengthCount}</p>{quantities.mergedViewCount!==undefined&&<p>{quantities.mergedViewCount} duplicate view observations consolidated.</p>}{quantities.identityNotes?.map((n,i)=><p key={i} role="status">{n}</p>)}<table className="w-full text-left border-collapse"><thead><tr>{['Type','Line tag','Bore','Material','Count','Known length mm','Projected mm','Unknown'].map(v=><th className="border p-1" key={v}>{v}</th>)}</tr></thead><tbody>{quantities.groups.map(g=><tr key={g.key}>{[g.kind,g.attributes.lineTag??'',g.attributes.boreMm??'',g.attributes.material??'',g.count,g.kind==='pipe'&&g.unknownLengthCount===g.count?'':g.lengthMm,g.projectedLengthMm||'',g.unknownLengthCount].map((v,i)=><td key={i} className="border p-1">{v}</td>)}</tr>)}</tbody></table></div>}
      {tab==='mto'&&!model.schematic&&<MaterialSchedulePanel model={model} options={session.present.options} onChange={options=>command({type:'options',options})} onReadCorrected={readCorrectedSchedule} onReadRegion={id=>void readMaterialRegion(id)} regions={sourceRegions.filter(r=>r.pageNumber===page.pageNumber)} busy={readingTable}/>}
      {tab==='3d'&&model.schematic&&<p>This view is a logical P&amp;ID, not physical piping. Native CAD remains editable.</p>}
      {tab==='3d'&&!model.schematic&&<Suspense fallback={<p>Loading 3D…</p>}><V3ThreeD model={model}/></Suspense>}
      {extrusionOpen&&extrusionEntity&&<Suspense fallback={<div className="border p-2">Loading extrusion profile… <button type="button" onClick={()=>setExtrusionOpen(false)}>Back</button></div>}><NativeExtrusionPanel entity={extrusionEntity} region={region.rect} onClose={()=>setExtrusionOpen(false)}/></Suspense>}
      {model.result.notes.length>0&&<details><summary>Reconstruction notes</summary>{model.result.notes.map((n,i)=><p key={i}>{n}</p>)}</details>}
    </>}
  </section>;
}
