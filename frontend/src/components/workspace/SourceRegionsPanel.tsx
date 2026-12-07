import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { readGuidedSourceCadPreview } from '@/adapters/pdf-renderer/openSourceCadPreview';
import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';
import {
  duplicateSourceRegion, engineeringDataStale, removeRecognitionGroup, removeSourceRegion,
  saveRecognitionGroup, saveSourceRegion, saveSourceRegionCalibration,
} from '@/core/engineering-workspace/store';
import {
  ENGINEERING_DISCIPLINES, fitsSourcePage, isScaledPlanRegion, RECOGNITION_REPRESENTATIONS,
  RECOGNITION_SCALE_BASES, RECOGNITION_SOURCES, rectFromDrag, REGION_LINES, REGION_OCR_PROFILES,
  REGION_PURPOSES, REGION_RELATIONSHIP_KINDS, REGION_SCALES, REGION_VIEWS, resetRegionRecognitionField,
  type EngineeringDiscipline, type RegionAdvancedSettings, type RegionPurpose, type RecognitionRepresentation,
  type RecognitionScaleBasis, type RecognitionSource, type RecognitionTarget, type RegionRelationshipKind,
  type SourceRegion, type SourceRegionRect,
} from '@/core/engineering-workspace/sourceRegions';
import { resolveRegionProfile, suggestRegionProfile, type RegionProfileSuggestion } from '@/core/engineering-v3/regionProfile';
import { acquireRegion } from '@/core/engineering-v3/acquisition';
import { dispatchRegionBatch } from '@/core/engineering-v3/regionDispatcher';
import { recoverNativeSourceScope } from '@/core/engineering-v3/sourceNativeSession';
import { extractSymbolTemplate } from '@/core/engineering-v3/symbolTemplates';
import { engineeringSessions } from '@/core/engineering-v3/sharedProject';
import { loadProject, persistProject, restoreSessions } from '@/core/engineering-v3/projectPersistence';
import { assertDocumentMutationOwner, captureDocumentMutationOwner, isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { SourceCadPreview } from '@/components/cad/SourceCadPreview';
import { guidedNtsIssue } from '@/core/engineering-workspace/guidedPipePreview';
import { GuidedNtsPreview } from './GuidedNtsPreview';
import { GuidedPlanCalibration } from './GuidedPlanCalibration';
import { RegionMtoReview } from './RegionMtoReview';
import { GuidedRegionOcr, guidedOcrLabels } from './GuidedRegionOcr';
import { applyRegionPreset, captureRegionPresetSettings } from '@/core/engineering-workspace/sourceRegionPresets';
import { SourceRegionPresetControls } from './SourceRegionPresetControls';
import { SourceRegionBatchReview } from './SourceRegionBatchReview';
import { useCadModelingStore, type VectorRegionPortOptions } from '@/core/cad-modeling/store';
import { useEngineeringInputs } from '@/core/engineering-workspace/inputs';
import { openCompletedSourceRegionOcr } from '@/core/ocr/sourceRegionOcrRequest';
import { OCR_AREA_CLEANUP_CHOICES } from '@/core/ocr/ocrAreaProcessing';
import { isOcrRegionImageCleanup } from '@/core/ocr/ocrRegionModel';
import { SAMPLE_DRAWING_REGION, SAMPLE_SCAN_REGION } from '@/core/engineering-workspace/sourceRegionSampleDefinition';

const EngineeringV3Workspace=lazy(()=>import('../engineering-v3/EngineeringV3Workspace'));

const labels: Record<string, string> = { unknown: 'Not specified', nts: 'Not to scale (NTS)', scaled: 'Scaled (not calibrated)',
  'paired-outlines': 'Paired outlines', 'hidden-line': 'Hidden line', drafting: 'Drafting marks' };
const PURPOSE_LABELS: Readonly<Record<RegionPurpose, string>> = {
  unknown: 'Not specified (General CAD fallback)',
  'general-cad': 'General CAD',
  piping: 'Piping',
  schematic: 'P&ID / PEFS',
  structural: 'Structural',
  equipment: 'Equipment',
  'material-table': 'Material table',
  dimensions: 'Dimensions',
  coordinates: 'Coordinates',
  'symbol-legend': 'Symbol legend',
  'symbol-example': 'Symbol example',
  'text-notes': 'Text notes',
  'drawing-metadata': 'Drawing metadata',
  mixed: 'Mixed',
  exclusion: 'Exclusion mask',
};

const TARGET_LABELS: Readonly<Record<RecognitionTarget, string>> = {
  'native-geometry': 'Native geometry',
  'pipe-routes': 'Pipe routes',
  fittings: 'Fittings',
  supports: 'Supports',
  equipment: 'Equipment',
  instruments: 'Instruments',
  'process-links': 'Process links',
  'signal-links': 'Signal links',
  'off-page-connectors': 'Off-page connectors',
  dimensions: 'Dimensions',
  coordinates: 'Coordinate callouts',
  'material-items': 'Material item numbers',
  symbols: 'Symbols',
  text: 'Text',
  tables: 'Tables',
  images: 'Images',
};

const PURPOSE_TARGETS: Readonly<Record<RegionPurpose, readonly RecognitionTarget[]>> = {
  unknown: ['native-geometry', 'text', 'tables', 'images'],
  'general-cad': ['native-geometry', 'symbols', 'text', 'tables', 'images'],
  piping: ['pipe-routes', 'fittings', 'dimensions', 'coordinates', 'supports', 'material-items'],
  schematic: ['process-links', 'signal-links', 'equipment', 'instruments', 'off-page-connectors'],
  structural: ['native-geometry', 'supports', 'dimensions'],
  equipment: ['equipment', 'native-geometry', 'symbols', 'dimensions'],
  'material-table': ['material-items', 'tables'],
  dimensions: ['dimensions', 'text'],
  coordinates: ['coordinates', 'text'],
  'symbol-legend': ['symbols', 'text', 'tables'],
  'symbol-example': ['symbols', 'native-geometry'],
  'text-notes': ['text'],
  'drawing-metadata': ['text'],
  mixed: ['native-geometry', 'pipe-routes', 'fittings', 'process-links', 'signal-links', 'dimensions', 'coordinates', 'material-items', 'text', 'tables'],
  exclusion: [],
};

const optionLabel = (value: string) => labels[value] ?? value.charAt(0).toUpperCase() + value.slice(1);
const button = 'rounded border px-2 py-1 disabled:opacity-50';
const primaryButton = 'rounded bg-indigo-700 px-3 py-1.5 font-semibold text-white hover:bg-indigo-800 disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-600';
const ENGINE_LABELS: Partial<Record<ReturnType<typeof resolveRegionProfile>['primaryEngine'], string>> = {
  'native-cad': 'General CAD', 'piping-v3': 'Piping', 'schematic-v3': 'P&ID / PEFS',
  'assembly-section-v3': 'Assembly section', 'section-v3': 'Pipe cross-section',
  'dimensions-v3': 'Dimensions', 'coordinates-v3': 'Coordinates', 'ocr-table': 'Material table OCR',
  'ocr-text': 'Text OCR', 'symbol-template': 'Drawing symbols', 'equipment-v3': 'Equipment',
};
const field = 'rounded border px-2 py-1 dark:bg-slate-900';
type Frame = { page: PDFPageProxy; doc: PDFDocumentProxy; owner: DocumentMutationOwner; width: number; height: number; image: ImageData };
type Point = { x: number; y: number };
export type SourceRegionMode = 'canvas' | 'mto' | 'ocr';
const modes: readonly { id: SourceRegionMode; label: string }[] = [
  {id:'canvas',label:'Canvas'}, {id:'mto',label:'MTO'}, {id:'ocr',label:'OCR'},
];
const sourceOcrHelp = {
  'clean-text':'For readable prose or labels. Uses selectable PDF text where available.',
  'low-contrast':'For faded or unevenly lit text. Enhances the crop before OCR.',
  'ruled-table':'For tables with visible grid lines. Review the readings cell by cell.',
  equation:'Preserves symbols for visual review and an editable LaTeX draft.',
};
type Draft = Omit<SourceRegion, 'rect'> & {rect: SourceRegionRect | null};

function SourcePageRaster({image,pageNumber}:{image:ImageData;pageNumber:number}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  useLayoutEffect(()=>{
    // Entering a review replaces this DOM canvas. Repaint on its own mount
    // as well as when the source image changes.
    canvas.current?.getContext('2d')?.putImageData(image,0,0);
  },[image]);
  return <canvas ref={canvas} width={image.width} height={image.height} className="block h-auto w-full"
    aria-label={`Read-only PDF source page ${pageNumber}`} />;
}

export function SourceRegionsPanel({ pdf, initialPage, sampleTour=false, visible=true, takeoffGeometry=false, portOptions, mode, entry, onModeChange, onPortOptionsChange, onLocateSourcePath, onOpenMto, onPorted, onOcrSidebar }: {
  pdf: PDFDocumentProxy | null; initialPage: number; sampleTour?:boolean; visible?:boolean;
  takeoffGeometry?:boolean;
  portOptions?:VectorRegionPortOptions; mode:SourceRegionMode; entry:number; onModeChange:(mode:SourceRegionMode)=>void;
  onPortOptionsChange:(options:VectorRegionPortOptions)=>void;
  onLocateSourcePath?:(preview:SourceScenePreview,pathId:string)=>void;
  onOpenMto:()=>void; onPorted:(pageNumber?:number)=>void; onOcrSidebar?:()=>void;
}) {
  const tabsId=useId();
  const [zoom,setZoom]=useState(1);
  const [targetPage, setTargetPage] = useState(initialPage);
  const pageNumber = Math.min(targetPage, pdf?.numPages ?? targetPage);
  const [frame, setFrame] = useState<Frame>();
  const [draft, setDraft] = useState<Draft>();
  const [drawing, setDrawing] = useState(false);
  const [dragRect,setDragRect]=useState<SourceRegionRect>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [planRegion,setPlanRegion]=useState<SourceRegion>();
  const [mtoRegion,setMtoRegion]=useState<SourceRegion>();
  const [ocrReview,setOcrReview]=useState<{region:SourceRegion;frame:Frame}>();
  const [batchReview,setBatchReview]=useState(false);
  const [v3Region,setV3Region]=useState<{region:SourceRegion;frame:Frame;autoRun?:boolean;reprocess?:boolean;reprocessSeq?:number;nativeEntry?:SourceScenePreview;cameraKey?:object}>();
  const nativeCamera=useRef<{key:string;value:object}|undefined>(undefined);
  const [preview, setPreview] = useState<{source:SourceScenePreview; ntsRegion?:SourceRegion}>();
  const [multiSelectedIds, setMultiSelectedIds] = useState<string[]>([]);
  const [suggestion, setSuggestion] = useState<RegionProfileSuggestion>();
  const [groupNameInput, setGroupNameInput] = useState('');
  const [relationKindChoice, setRelationKindChoice] = useState<RegionRelationshipKind>('material-schedule');
  const capture = useRef<{pointer: number; start: Point} | null>(null);
  const previewRequest = useRef<AbortController | null>(null);
  const sourcePageRef = useRef<HTMLDivElement>(null);
  const regionSettingsRef = useRef<HTMLElement>(null);
  const [showBatchTools,setShowBatchTools]=useState(false);
  const [showCanvasTools,setShowCanvasTools]=useState(false);
  const [seenEntry,setSeenEntry]=useState(entry);
  const [seenOcrSource,setSeenOcrSource]=useState({pdf,visible});
  if(seenOcrSource.pdf!==pdf || seenOcrSource.visible!==visible) {
    setSeenOcrSource({pdf,visible});
    setOcrReview(undefined);
    setV3Region(undefined);
  }
  if(seenEntry!==entry) {
    // A new entry returns to the selector, not a previous mode's review.
    // Keep the page and draft, which belong to the shared source workspace.
    setSeenEntry(entry);
    if(takeoffGeometry) {
      setTargetPage(initialPage);
      setDraft(undefined);
      setDrawing(false);
      setDragRect(undefined);
      setPreviewing(false);
      setError('');
      setNotice('');
    }
    setPreview(undefined);
    setPlanRegion(undefined);
    setOcrReview(undefined);
    setMtoRegion(undefined);
    setBatchReview(false);
    setV3Region(undefined);
  }
  const {annotations,pageCalibrations,data}=useEngineeringInputs();
  const stale = !!pdf && engineeringDataStale(captureDocumentMutationOwner().session.workingBytes);
  const current = frame?.doc === pdf && frame?.page.pageNumber === pageNumber && isDocumentMutationOwnerCurrent(frame.owner) ? frame : undefined;
  const rows = data.regions?.filter(region => region.pageNumber === pageNumber) ?? [];
  const allSavedRegions = data.regions ?? [];
  const recognitionGroups = data.recognitionGroups ?? [];
  const selectedId = draft?.id;
  const savedSelection = rows.find(region=>region===draft);
  const canReprocessDraft = Boolean(draft?.rect && rows.some(region=>region.id===draft.id
    && region.rect.x===draft.rect?.x && region.rect.y===draft.rect?.y
    && region.rect.width===draft.rect?.width && region.rect.height===draft.rect?.height));
  const selected = !stale && current && draft?.pageNumber===pageNumber && draft.rect
    && draft.rect.width>=4 && draft.rect.height>=4 && fitsSourcePage(draft.rect,current.width,current.height)
    ? {...draft,name:draft.name.trim()||`Page ${pageNumber} selection`,rect:draft.rect}
    : undefined;
  const resolvedDraft = selected ? resolveRegionProfile(selected) : draft?.recognition ? resolveRegionProfile({ ...draft, rect: draft.rect ?? { x: 0, y: 0, width: 10, height: 10 } }) : undefined;
  const activePurpose: RegionPurpose = draft?.recognition?.purpose ?? resolvedDraft?.purpose ?? 'unknown';
  const ntsIssue = selected ? guidedNtsIssue(selected) : null;
  const versionThreePipe=portOptions?.mode==='pipe'&&portOptions.pipeOutput!=='annotations';
  const explicitConversion=portOptions?.mode==='pipe'?portOptions.pipeOutput==='annotations':portOptions?.editableCanvasObjects===true;
  const visibleMultiSelectedIds = multiSelectedIds.filter(id => allSavedRegions.some(r => r.id === id));
  const canRun=Boolean(selected) && !previewing && !drawing;

  function patchRecognition(patch: Partial<NonNullable<SourceRegion['recognition']>>, sync?: Partial<Pick<SourceRegion, 'view' | 'scale' | 'lines' | 'ocrProfile'>>) {
    setDraft(prev => {
      if (!prev) return prev;
      const currentPurpose = prev.recognition?.purpose ?? 'unknown';
      return {
        ...prev,
        ...sync,
        recognition: {
          purpose: currentPurpose,
          ...prev.recognition,
          ...patch,
        },
      };
    });
  }

  function patchAdvanced(patch: Partial<RegionAdvancedSettings>) {
    setDraft(prev => {
      if (!prev) return prev;
      const currentPurpose = prev.recognition?.purpose ?? 'unknown';
      const nextAdv: RegionAdvancedSettings = { ...(prev.recognition?.advanced ?? {}), ...patch };
      for (const [k, v] of Object.entries(nextAdv)) {
        if (v === undefined) delete nextAdv[k as keyof RegionAdvancedSettings];
      }
      return {
        ...prev,
        recognition: {
          purpose: currentPurpose,
          ...prev.recognition,
          ...(Object.keys(nextAdv).length ? { advanced: nextAdv } : {}),
        },
      };
    });
  }

  async function handleSuggestPurpose() {
    if (!current || !selected) return;
    setPreviewing(true); setError(''); setNotice('');
    try {
      const docId = current.owner.session.documentKey ?? selected.id;
      const revision = current.owner.session.activeRevisionId ?? docId;
      const acquired = await acquireRegion(current.page, { documentId: docId, revision, region: selected }, resolveRegionProfile(selected).engineeringProfile ?? {
        view: 'plan', representation: 'centerline', source: 'native', scale: selected.scale, tolerancePt: 0.35, minPairWidthPt: 1, maxPairWidthPt: 50, thickStrokePt: 2,
      });
      const sug = suggestRegionProfile({ paths: acquired.paths, text: acquired.text, ocr: acquired.ocr });
      setSuggestion(sug);
      setNotice(`Suggested purpose: ${PURPOSE_LABELS[sug.purpose]} (${sug.reason})`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not inspect region geometry for suggestion.');
    } finally {
      setPreviewing(false);
    }
  }

  async function handleCaptureSymbolTemplate() {
    if (!current || !selected) return;
    setPreviewing(true); setError(''); setNotice('');
    try {
      const docId = current.owner.session.documentKey ?? selected.id;
      const revision = current.owner.session.activeRevisionId ?? docId;
      const acquired = await acquireRegion(current.page, { documentId: docId, revision, region: selected }, {
        view: 'plan', representation: 'centerline', source: 'native', scale: selected.scale, tolerancePt: 0.35, minPairWidthPt: 1, maxPairWidthPt: 50, thickStrokePt: 2,
      });
      const curTpl = selected.recognition?.symbolTemplate;
      const template = extractSymbolTemplate({
        acquired,
        name: curTpl?.name || selected.name,
        componentType: curTpl?.componentType || 'valve',
        portCount: curTpl?.portCount,
        allowRotation: curTpl?.allowRotation,
        allowReflection: curTpl?.allowReflection,
        allowUniformScale: curTpl?.allowUniformScale,
      });
      const updated = saveSourceRegion(current.owner, {
        ...selected,
        recognition: {
          purpose: selected.recognition?.purpose === 'symbol-legend' ? 'symbol-legend' : 'symbol-example',
          ...selected.recognition,
          symbolTemplate: template,
        },
      });
      setDraft(updated);
      setNotice(`Captured symbol template "${template.name}" (${template.ports?.length ?? 0} ports, ${template.segments?.length ?? 0} segments).`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not extract symbol template.');
    } finally {
      setPreviewing(false);
    }
  }

  function handleDuplicateRegion() {
    if (!current || !draft || !rows.some(r => r.id === draft.id)) return;
    setError('');
    try {
      const copy = duplicateSourceRegion(current.owner, draft.id);
      if (copy) {
        setDraft(copy);
        setNotice(`Duplicated region as "${copy.name}".`);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Region could not be duplicated.');
    }
  }

  function handlePortOrReprocessV3(reprocess: boolean) {
    if (!current || !selected) return;
    stopDrawing(); setError(''); setNotice('');
    try {
      if (!fitsSourcePage(selected.rect, current.width, current.height)) throw new Error('Region is outside this PDF page.');
      const saved = saveSourceRegion(current.owner, selected);
      setDraft(saved);
      if (reprocess) {
        setNotice(`Reprocessing "${saved.name}" with current recognition profile...`);
      }
      setV3Region(prev=>({
        region:saved,
        frame:current,
        autoRun:true,
        reprocess,
        reprocessSeq:(prev?.reprocessSeq??0)+1,
      }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Region could not be saved or ported.');
    }
  }

  async function handleBatchPort(reprocess: boolean) {
    if (!current || stale) return;
    const targets = allSavedRegions.filter(r => visibleMultiSelectedIds.includes(r.id));
    if (!targets.length) {
      setNotice('Select one or more saved regions first.');
      return;
    }
    setPreviewing(true); setError(''); setNotice('');
    try {
      const docId = current.owner.session.documentKey ?? targets[0].id;
      const revision = current.owner.session.activeRevisionId ?? docId;
      const pagesByNumber = new Map<number, PDFPageProxy>([[current.page.pageNumber, current.page]]);
      const existingSessions = engineeringSessions(docId);
      if (typeof indexedDB !== 'undefined') {
        const recovered = await loadProject(docId);
        assertDocumentMutationOwner(current.owner);
        if (recovered) restoreSessions(recovered, existingSessions);
      }
      const keyFor = (r: SourceRegion) => JSON.stringify([revision, r.id, r.rect]);
      const targetsById = new Map(targets.map(r => [r.id, r]));
      const sessionsByRegionId = new Map(targets.flatMap(r => {
        const session = existingSessions.get(keyFor(r));
        return session ? [[r.id, session] as const] : [];
      }));
      const batch = await dispatchRegionBatch({
        documentId: docId,
        revisionId: revision,
        selectedRegions: targets,
        allRegions: allSavedRegions,
        groups: recognitionGroups,
        pagesByNumber,
        document: current.doc,
        owner: current.owner,
        sessionsByRegionId,
      });
      assertDocumentMutationOwner(current.owner);
      let updated = 0;
      let changedWhileRunning = 0;
      for (const res of batch.resultsByRegion.values()) {
        const regionObj = targetsById.get(res.regionId);
        if (!regionObj || res.stale || res.cancelled || res.errors.length) continue;
        if (!res.session) {
          updated++;
          continue;
        }
        const key = keyFor(regionObj);
        if (existingSessions.get(key) !== sessionsByRegionId.get(regionObj.id)) {
          changedWhileRunning++;
          continue;
        }
        existingSessions.set(key, res.session);
        updated++;
      }
      let storageWarning = '';
      if (typeof indexedDB !== 'undefined' && updated) {
        try { await persistProject(docId, existingSessions); }
        catch { storageWarning = ' Local save unavailable. Export a project ZIP to retain changes.'; }
      }
      const errCount = batch.errorsByRegion.size;
      const warnSuffix = batch.cycleWarnings.length ? ` Warnings: ${batch.cycleWarnings.join(' ')}` : '';
      const conflictSuffix = changedWhileRunning ? ` Kept newer edits in ${changedWhileRunning} region(s).` : '';
      setNotice(
        `${reprocess ? 'Reprocessed' : 'Ported'} ${updated} region(s) in dependency order${errCount ? ` (${errCount} had errors)` : ''}.${conflictSuffix}${warnSuffix}${storageWarning}`,
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Batch region processing failed.');
    } finally {
      setPreviewing(false);
    }
  }
  const putRegionInMode=(next:SourceRegionMode)=>{
    onModeChange(next);
    setError('');
    setNotice('');
  };

  useLayoutEffect(()=>()=>previewRequest.current?.abort(),[entry]);

  useEffect(()=>{
    if(!visible) previewRequest.current?.abort();
  },[visible]);

  function stopDrawing() {
    capture.current=null;
    setDragRect(undefined);
    setDrawing(false);
  }

  useEffect(() => {
    if (!pdf) return;
    const ctl = new AbortController();
    const owner = captureDocumentMutationOwner();
    void (async () => {
      try {
        const page = await pdf.getPage(pageNumber);
        if (ctl.signal.aborted) return;
        const {width, height} = page.getViewport({scale:1});
        const image = await PdfRendererAdapter.rasterizePageRegion(page, {
          scale: Math.min(1.6, 1800 / Math.max(width, height)), signal: ctl.signal, includeNativeAnnotations: true,
        });
        if (!ctl.signal.aborted && isDocumentMutationOwnerCurrent(owner)) setFrame({page, doc:pdf, owner, width, height, image});
      } catch (reason) {
        if (!ctl.signal.aborted && isDocumentMutationOwnerCurrent(owner)) {
          setError(reason instanceof Error ? reason.message : 'Source page could not be rendered.');
        }
      }
    })();
    return () => { ctl.abort(); previewRequest.current?.abort(); };
  }, [pdf, pageNumber]);

  function navigate(n:number) {
    setTargetPage(n); setFrame(undefined); setDraft(undefined); setPreview(undefined);
    stopDrawing(); setError(''); setNotice(''); setPreviewing(false);
  }
  function pickSample(id:string, nextMode:SourceRegionMode) {
    const region=data.regions?.find(region=>region.id===id);
    if(!region)return;
    if(region.pageNumber!==pageNumber)navigate(region.pageNumber);
    setDraft(region);setDrawing(false);putRegionInMode(nextMode);
  }
  function point(event: PointerEvent<HTMLDivElement>): Point {
    const box=event.currentTarget.getBoundingClientRect();
    const clamp=(n:number)=>Math.min(1,Math.max(0,n));
    return {x:clamp((event.clientX-box.left)/box.width)*(current?.width??0),
      y:clamp((event.clientY-box.top)/box.height)*(current?.height??0)};
  }
  function startDrawing() {
    setDrawing(true);
    requestAnimationFrame(()=>sourcePageRef.current?.scrollIntoView({block:'nearest'}));
  }
  function add() {
    setDraft({id:'region-'+crypto.randomUUID(), name:'', pageNumber, rect:null, view:'unknown', scale:'unknown', lines:'unknown'});
    capture.current=null;setDragRect(undefined);startDrawing();setError('');setNotice('');
  }
  function save() {
    if (!current || !draft?.rect) return;
    setError('');
    try {
      if (!fitsSourcePage(draft.rect, current.width, current.height)) throw new Error('Region is outside this PDF page.');
      setDraft(saveSourceRegion(current.owner, {...draft, rect:draft.rect}));
      setDrawing(false);
      setNotice('Region saved in this project. Use Save Project to keep a copy.');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Region could not be saved.'); }
  }
  async function run(region:SourceRegion, action:'preview'|'nts'|'port', options=portOptions) {
    const useEngineeringV3Pipe = options===portOptions && versionThreePipe;
    const importEditable = options===portOptions ? explicitConversion : options?.editableCanvasObjects;
    if (!current || stale || !fitsSourcePage(region.rect,current.width,current.height)) {
      setError('Region is outside this source page.'); return;
    }
    previewRequest.current?.abort();
    const ctl = new AbortController();
    previewRequest.current = ctl;
    stopDrawing();setPreviewing(true);setError('');setNotice('');
    try {
      const currentRevision=()=>!ctl.signal.aborted && isDocumentMutationOwnerCurrent(current.owner);
      if(action==='port'&&(region.view==='section'||region.view==='assembly-section')&&!importEditable){
        const saved=saveSourceRegion(current.owner,region);
        setDraft(saved);
        setV3Region({region:saved,frame:current,autoRun:true});
        useCadModelingStore.getState().setVectorRoiStatus('Opening '+(region.view==='section'?'Pipe Cross-Section':'Assembly Section')+' in Canvas V3. No annotations were added.');
        return;
      }
      if(action==='port'&&useEngineeringV3Pipe){
        const previous=region.recognition;
        const purpose=previous?.purpose==='mixed'||previous?.purpose==='schematic'||region.view==='schematic'?(previous?.purpose==='mixed'?'mixed':'schematic'):'piping';
        const layers=options?.selectedLayer?[options.selectedLayer]:previous?.advanced?.layers;
        const engineeringRegion:SourceRegion={...region,recognition:{...previous,purpose,
          ...(layers?{advanced:{...previous?.advanced,layers}}:{})}};
        if(!currentRevision())return;
        const saved=saveSourceRegion(current.owner,engineeringRegion);
        setDraft(saved);
        setV3Region({region:saved,frame:current,autoRun:true});
        useCadModelingStore.getState().setVectorRoiStatus('Opening Pipe Runs in Canvas V3. No annotations were added.');
        return;
      }
      if(action==='port' && options && importEditable) {
        const [{portPdfPageVectorsToAnnotations},{commitVectorPort},{resolvePageDisplayCalibration}]=await Promise.all([
          import('@/adapters/pdf-renderer/pdfVectorToCanvasService'),
          import('@/core/cad-modeling/commitVectorPort'),
          import('@/core/annotations/calibration'),
        ]);
        if(!currentRevision()) return;
        const result=await portPdfPageVectorsToAnnotations(current.page,{
          mode:options.mode,
          pageId:current.owner.session.pageGraph?.pages[region.pageNumber-1]?.pageId,
          calibration:resolvePageDisplayCalibration(pageCalibrations[region.pageNumber],annotations,region.pageNumber),
          extract:{
            regionRect:region.rect,
            includeLayers:options.selectedLayer?[options.selectedLayer]:undefined,
            includeTextAnchors:options.includeTextLabels||options.attachBranchLabels,
          },
          import:{importTextLabels:options.includeTextLabels},
          attachBranchLabels:options.attachBranchLabels,
        });
        if(!currentRevision()) return;
        const cad=useCadModelingStore.getState();
        if(result.layersDetected.length)cad.setVectorLayersDetected(result.layersDetected);
        const committed=commitVectorPort(current.owner,result.annotations,options.mode,region.pageNumber);
        if(committed==='committed') {
          cad.setVectorRoiStatus(`Ported region: ${result.stats.polylinesCreated} polylines, ${result.stats.linesCreated} lines, ${result.stats.rectsCreated} rects, ${result.stats.polygonsCreated} polygons, ${result.attachedBranchCount} tags`);
          onPorted(region.pageNumber);
        } else if(committed==='no-geometry') {
          setNotice('No editable vectors found in this rectangle. For scans, select Recognize area under OCR.');
        }
        return;
      }
      const result=await readGuidedSourceCadPreview(current.page,current.owner,region.rect,current.image,ctl.signal);
      if (!currentRevision() || !result) return;
      if(action==='port') {
        const layer=portOptions?.selectedLayer;
        if(!result.scene.paths.some(path=>!layer||path.layerName===layer)) {
          setNotice(layer?'No paths from the selected layer are fully inside this rectangle.'
            :'No vector paths are fully inside this rectangle. Enlarge it or select Recognize area under OCR for scans.');
          return;
        }
        const reference=await PdfRendererAdapter.rasterizePageRegion(current.page,{
          scale:Math.min(1.5,2400/Math.max(current.width,current.height)),signal:ctl.signal,
        });
        if(!currentRevision())return;
        const documentId=current.owner.session.documentKey??region.id;
        const revision=current.owner.session.activeRevisionId??documentId;
        const recovered=await recoverNativeSourceScope(result,region,ctl.signal);
        if(!currentRevision())return;
        const migrationNote=recovered.restored?` Restored ${recovered.restored} matching CAD edits into V3.`
          :recovered.localRecoveryUnavailable?' Local recovery could not be checked; existing CAD was not imported automatically.':'';
        const saved=saveSourceRegion(current.owner,region);
        setDraft(saved);
        const cameraId=JSON.stringify([documentId,revision,saved.id,saved.rect,layer]);
        if(nativeCamera.current?.key!==cameraId)nativeCamera.current={key:cameraId,value:{}};
        setV3Region({region:saved,frame:current,cameraKey:nativeCamera.current.value,nativeEntry:{...result,reference,layer,sourceRegion:saved,fullPageReference:true}});
        useCadModelingStore.getState().setVectorRoiStatus('CAD region loaded in Canvas V3. No annotations were added.'+migrationNote);
      } else setPreview({source:{...result,sourceRegion:region}, ...(action==='nts' ? {ntsRegion:region} : {})});
    } catch (reason) {
      if (!ctl.signal.aborted) setError(reason instanceof Error ? reason.message : 'CAD preview could not be prepared.');
    } finally {
      if (previewRequest.current===ctl) {
        previewRequest.current=null;
        setPreviewing(false);
      }
    }
  }
  function openV3Page(){
    if(!current)return;
    stopDrawing();
    const rect={x:0,y:0,width:current.width,height:current.height};
    const region:SourceRegion={id:'v3-page-'+pageNumber,pageNumber,name:'Whole page '+pageNumber,rect,view:draft?.view??'unknown',scale:draft?.scale??'unknown',lines:draft?.lines??'unknown'};
    setV3Region({region,frame:current});
  }
  if(v3Region && current===v3Region.frame && visible) return <Suspense fallback={<p role="status">Loading Engineering V3…</p>}><EngineeringV3Workspace key={JSON.stringify([current.owner.session.activeRevisionId,v3Region.region.id,v3Region.region.rect,v3Region.autoRun?'auto':'manual',v3Region.reprocessSeq??0])} document={current.doc} page={current.page} owner={current.owner} region={v3Region.region} reference={v3Region.nativeEntry?.reference??current.image} nativeEntry={v3Region.nativeEntry} cameraKey={v3Region.cameraKey} autoRun={v3Region.autoRun} reprocess={v3Region.reprocess} onLocateSourcePath={onLocateSourcePath} onBack={()=>setV3Region(undefined)}/></Suspense>;
  if (batchReview && pdf) {
    return <SourceRegionBatchReview pdf={pdf} regions={data.regions??[]} onBack={()=>setBatchReview(false)}/>;
  }
  if (mtoRegion && current && visible) {
    return <RegionMtoReview document={current.doc} page={current.page} owner={current.owner} region={mtoRegion}
      onBack={()=>setMtoRegion(undefined)} onLoaded={()=>{setMtoRegion(undefined);onPorted();}} />;
  }
  if (ocrReview && current === ocrReview.frame && visible && !stale && mode==='ocr') {
    return <GuidedRegionOcr document={current.doc} page={current.page} region={ocrReview.region} owner={current.owner}
      onBack={()=>setOcrReview(undefined)}
      onOpenInOcrPane={(initialResult,initialLatex,initialSettings)=>{
        openCompletedSourceRegionOcr({
          document:current.doc,page:current.page,owner:current.owner,region:ocrReview.region,initialResult,initialLatex,initialSettings,
        });
        onOcrSidebar?.();
        setOcrReview(undefined);
      }} />;
  }
  if (planRegion && current) {
    return <GuidedPlanCalibration region={planRegion} image={current.image} pageWidth={current.width} pageHeight={current.height}
      onBack={()=>setPlanRegion(undefined)} onSave={(previous,witnesses)=>{
        const updated=saveSourceRegionCalibration(current.owner,previous,witnesses);
        setDraft(updated);setNotice('Calibration saved. Use Save Project to keep it.');
        return updated;
      }} />;
  }
  if (preview?.ntsRegion && current) {
    return <GuidedNtsPreview region={preview.ntsRegion} preview={preview.source} onBack={()=>setPreview(undefined)} />;
  }
  if (preview && current) return <section aria-label="Guided CAD preview" className="flex min-h-0 flex-1 flex-col overflow-hidden">
    <div className="flex shrink-0 items-center gap-2 border-b p-2 text-xs">
      <button className={button} type="button" onClick={()=>setPreview(undefined)}>Back to Source Regions</button>
      <strong>Read-only CAD Shapes</strong>
    </div>
    <SourceCadPreview preview={preview.source} readOnly />
  </section>;
  return <section aria-label="Source Regions" className="min-h-0 flex-1 overflow-auto p-3 text-sm">
    <h3 className="font-semibold">Source Regions</h3>
    {sampleTour && <section aria-label="Practice project guide" className="mb-2 space-y-1 rounded border border-sky-300 p-2 text-xs dark:border-sky-800">
      <h4 className="font-semibold">Source Regions practice</h4>
      <p>Open a marked region below. Preview the CAD shapes or NTS gaps on the drawing, then select Recognize area on the scanned table.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={!current||previewing||!data.regions?.some(r=>r.id===SAMPLE_DRAWING_REGION.id)}
          onClick={()=>pickSample(SAMPLE_DRAWING_REGION.id,'canvas')}>1. Select drawing region</button>
        <button type="button" className={button} disabled={!current||previewing||!data.regions?.some(r=>r.id===SAMPLE_SCAN_REGION.id)}
          onClick={()=>pickSample(SAMPLE_SCAN_REGION.id,'ocr')}>2. Select scanned table</button>
      </div>
    </section>}
    <p className="mb-2 text-xs">{mode==='canvas'
      ? 'Crop a PDF region, describe the drawing, then open it in Canvas V3. The original PDF stays unchanged.'
      : 'Canvas, MTO and OCR share this read-only PDF crop. Normal PDF stays independent.'}</p>
    {!pdf && <p role="status">Open a PDF to mark source regions.</p>}
    {pdf && <div className="mb-2 flex flex-wrap items-center gap-2 text-xs" aria-label="Source page navigation">
      <button className={button} type="button" disabled={pageNumber<=1 || previewing} onClick={()=>navigate(pageNumber-1)}>Previous source page</button>
      <label>Source page <input key={pageNumber} className={field+' w-20'} type="number" min={1} max={pdf.numPages}
        defaultValue={pageNumber} onKeyDown={event=>{
          const n=Number(event.currentTarget.value);
          if(event.key==='Enter' && Number.isInteger(n) && n>=1 && n<=pdf.numPages && n!==pageNumber) navigate(n);
        }} disabled={previewing} /></label>
      <span>of {pdf.numPages}</span>
      <button className={button} type="button" disabled={pageNumber>=pdf.numPages || previewing} onClick={()=>navigate(pageNumber+1)}>Next source page</button>
      <button className={primaryButton} type="button" disabled={!current || previewing || stale} onClick={add}>Draw new region</button>
      <button className={button} type="button" disabled={!current||drawing||zoom===1} onClick={()=>setZoom(1)}>Fit source page</button>
      <button className={button} type="button" aria-label="Zoom out source PDF" disabled={!current||drawing||zoom===1}
        onClick={()=>setZoom(value=>Math.max(1,value-.25))}>−</button>
      <button className={button} type="button" aria-label="Zoom in source PDF" disabled={!current||drawing||zoom===3}
        onClick={()=>setZoom(value=>Math.min(3,value+.25))}>+</button>
    </div>}
    {stale && <p role="status">Canvas/MTO data belongs to an earlier PDF revision. Reopen the matching project to use its saved regions.</p>}
    {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {pdf && !current && !error && <p role="status">Loading source PDF page…</p>}
    {current && <>
      {rows.length > 0 && <div className="mb-2 space-y-1">
        <ul className="flex flex-wrap gap-1" aria-label="Saved source regions">
          {rows.map(region=><li key={region.id} className="inline-flex items-center gap-1">
            {showBatchTools && <input type="checkbox" aria-label={`Select region ${region.name}`} disabled={previewing}
              checked={visibleMultiSelectedIds.includes(region.id)}
              onChange={e=>setMultiSelectedIds(prev=>e.target.checked?[...new Set([...prev,region.id])]:prev.filter(id=>id!==region.id))} />}
            <button type="button" className={button} aria-pressed={region.id===selectedId} disabled={previewing}
              onClick={()=>{setDraft(region);setSuggestion(undefined);setDrawing(false);setError('');setNotice('');}}>{region.name}</button>
          </li>)}
        </ul>
        <details open={showBatchTools} onToggle={event=>setShowBatchTools(event.currentTarget.open)} className="text-xs">
          <summary className="cursor-pointer">Batch actions{visibleMultiSelectedIds.length ? ` (${visibleMultiSelectedIds.length} selected)` : ''}</summary>
          <div className="mt-1 flex flex-wrap gap-1">
          <button type="button" className={button} disabled={previewing} onClick={()=>setMultiSelectedIds(allSavedRegions.map(r=>r.id))}>Select All</button>
          <button type="button" className={button} disabled={previewing||visibleMultiSelectedIds.length===0} onClick={()=>setMultiSelectedIds([])}>Clear Selection</button>
          <button type="button" className={button} disabled={previewing||stale||visibleMultiSelectedIds.length===0} onClick={()=>void handleBatchPort(false)}>Port Selected Regions</button>
          <button type="button" className={button} disabled={previewing||stale||visibleMultiSelectedIds.length===0} onClick={()=>void handleBatchPort(true)}>Reprocess Selected Regions</button>
          </div>
        </details>
      </div>}
      <div role="tablist" aria-label="Source region mode" className="mt-2 grid grid-cols-3 gap-1 rounded border p-1 text-xs">
        {modes.map(({id,label},index)=><button key={id} id={tabsId+'-'+id} type="button" role="tab"
          aria-selected={mode===id} aria-controls={tabsId+'-panel-'+id} tabIndex={mode===id?0:-1}
          disabled={previewing}
          className={button+' aria-selected:border-sky-500 aria-selected:bg-sky-100 dark:aria-selected:bg-sky-900'}
          onClick={()=>putRegionInMode(id)}
          onKeyDown={event=>{
            const delta=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0;
            const next=event.key==='Home'?0:event.key==='End'?modes.length-1:delta?(index+delta+modes.length)%modes.length:null;
            if(next===null)return;
            event.preventDefault();event.stopPropagation();
            const nextId=modes[next].id;
            putRegionInMode(nextId);
            document.getElementById(tabsId+'-'+nextId)?.focus();
          }}>{label}</button>)}
      </div>
      {drawing && <div className="mb-2 flex items-center gap-2 text-xs">
        <p role="status">Drag a box on the source page. Press Escape to stop drawing.</p>
        <button className={button} type="button" onClick={stopDrawing}>Cancel rectangle</button>
      </div>}
      <div className="overflow-auto" aria-label="Source PDF viewport">
        <div ref={sourcePageRef} className="relative mx-auto bg-white shadow" data-testid="source-region-page"
          style={{width:`min(${100*zoom}%, ${56*zoom}rem, ${60*zoom*current.width/current.height}dvh)`,
            touchAction:drawing?'none':undefined,cursor:drawing?'crosshair':'default'}}
          tabIndex={drawing?0:undefined} onKeyDown={event=>{if(event.key==='Escape'&&drawing){event.stopPropagation();stopDrawing();}}}
          onPointerDown={event=>{
            if(!drawing || event.button!==0 || capture.current) return;
            event.currentTarget.focus({preventScroll:true});event.currentTarget.setPointerCapture(event.pointerId);
            capture.current={pointer:event.pointerId,start:point(event)};
          }}
          onPointerMove={event=>{
            if(capture.current?.pointer!==event.pointerId)return;
            const rect=rectFromDrag(capture.current.start,point(event));
            setDragRect(rect);
          }}
          onPointerUp={event=>{
            if(capture.current?.pointer!==event.pointerId)return;
            const rect=rectFromDrag(capture.current.start,point(event));
            stopDrawing();
            if(rect.width<4||rect.height<4) {setError('Draw a larger rectangle (at least 4 × 4 PDF points).');return;}
            setError('');
            setDraft(value=>value?{...value,rect,calibration:undefined,...(value.recognition?{recognition:{...value.recognition,sectionCutConfirmed:undefined}}:{})}:value);
            if(mode==='canvas')requestAnimationFrame(()=>regionSettingsRef.current?.scrollIntoView({block:'nearest'}));
          }}
          onPointerCancel={stopDrawing} onLostPointerCapture={()=>{if(capture.current)stopDrawing();}}>
          <SourcePageRaster image={current.image} pageNumber={pageNumber} />
          <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${current.width} ${current.height}`} preserveAspectRatio="none">
            {rows.filter(region=>region.id!==selectedId).map(region=><rect key={region.id} {...region.rect}
              fill="#0ea5e930" stroke="#0369a1" vectorEffect="non-scaling-stroke" strokeWidth={2} />)}
            {(dragRect || draft?.rect) && <rect {...(dragRect ?? draft?.rect)} fill="#0ea5e950" stroke="#0369a1" vectorEffect="non-scaling-stroke" strokeWidth={2} strokeDasharray="5 3" />}
          </svg>
        </div>
      </div>
      {draft && <section ref={regionSettingsRef} aria-label="Region setup" className="my-2 flex scroll-m-2 flex-wrap gap-2 rounded border p-2 text-xs">
        <h4 className="w-full font-semibold">{mode==='canvas'?'Describe the selected region':'Selected region'}</h4>
        <label>Name <input className={field} maxLength={100} value={draft.name} disabled={previewing}
          onChange={e=>setDraft({...draft,name:e.target.value})} /></label>
        <label>Purpose <select aria-label="Purpose" className={field} value={activePurpose} disabled={previewing}
          onChange={e=>{
            const purpose=e.target.value as RegionPurpose;
            const sync: Partial<Pick<SourceRegion, 'view' | 'ocrProfile'>> = {};
            if (purpose === 'schematic') sync.view = 'schematic';
            else if (draft.view === 'schematic') sync.view = 'plan';
            if (purpose === 'material-table' && !draft.ocrProfile) sync.ocrProfile = 'ruled-table';
            if ((purpose === 'text-notes' || purpose === 'drawing-metadata') && !draft.ocrProfile) sync.ocrProfile = 'clean-text';
            patchRecognition({ purpose }, sync);
          }}>
          {REGION_PURPOSES.map(p=><option key={p} value={p}>{PURPOSE_LABELS[p]}</option>)}
        </select></label>
        {mode==='canvas' && <div className="flex w-full flex-wrap items-center gap-2">
            <label>View <select aria-label="View" className={field} value={draft.view} disabled={previewing}
              onChange={e=>{
                const view=e.target.value as Draft['view'];
                setDraft({...draft,view,...(draft.recognition&&view!=='section'?{recognition:{...draft.recognition,sectionCutConfirmed:undefined}}:{})});
              }}>
              {REGION_VIEWS.map(value=><option key={value} value={value}>{value==='section'?'Pipe Cross-Section':value==='assembly-section'?'Assembly Section':optionLabel(value)}</option>)}</select></label>
            {draft.view==='section'&&<label><input type="checkbox"
              checked={draft.recognition?.sectionCutConfirmed===true} disabled={previewing}
              onChange={e=>patchRecognition({sectionCutConfirmed:e.target.checked?true:undefined})}/>
              The drawing identifies this region as a pipe cross-section</label>}
            <label>Scale <select aria-label="Scale" className={field} value={draft.scale} disabled={previewing}
              onChange={e=>setDraft({...draft,scale:e.target.value as Draft['scale'],
                ...(draft.recognition?.scaleBasis?{recognition:{...draft.recognition,scaleBasis:undefined}}:{})})}>
              {REGION_SCALES.map(value=><option key={value} value={value}>
                {value==='scaled'&&draft.calibration?'Scaled (calibrated)':optionLabel(value)}
              </option>)}</select></label>
            <label>Lines represent <select aria-label="Lines represent" className={field} value={draft.lines} disabled={previewing}
              onChange={e=>setDraft({...draft,lines:e.target.value as Draft['lines']})}>
              {REGION_LINES.map(value=><option key={value} value={value}>{optionLabel(value)}</option>)}</select></label>
        </div>}
        <div className="flex w-full flex-wrap items-center gap-2">
          {takeoffGeometry && mode==='canvas' && <button className={primaryButton} type="button" disabled={!canRun}
            onClick={()=>{if(selected)void run(selected,'port',{mode:'cad',editableCanvasObjects:true,includeTextLabels:false,attachBranchLabels:false});}}>
            Add selected geometry to MTO</button>}
          {!takeoffGeometry && mode==='canvas' && <button className={primaryButton} type="button" disabled={!canRun}
            onClick={()=>handlePortOrReprocessV3(false)}>Save &amp; open in Canvas V3</button>}
          <button className={button} type="button" disabled={!canRun || !draft.name.trim()} onClick={save}>Save region</button>
          <button className={button} type="button" disabled={previewing || drawing || stale} onClick={startDrawing}>
            {draft.rect?'Redraw rectangle':'Draw rectangle'}
          </button>
          {mode==='canvas' && canReprocessDraft && <button className={button} type="button" disabled={!canRun}
            onClick={()=>handlePortOrReprocessV3(true)}>Reprocess Region</button>}
        </div>
        {mode==='canvas' && selected && resolvedDraft && <p aria-live="polite" className="w-full text-slate-700 dark:text-slate-200">
          Recognition: <strong>{ENGINE_LABELS[resolvedDraft.primaryEngine] ?? PURPOSE_LABELS[resolvedDraft.purpose]}</strong>
          {selected.lines==='paired-outlines' && resolvedDraft.engineeringProfile?.representation==='pipe-od' && ' · Pipe OD from paired outlines'}
          {resolvedDraft.engineeringProfile?.scale==='unknown' && ' · Uncalibrated'}
        </p>}
        <details className="w-full">
          <summary className="cursor-pointer">Region options</summary>
          <div className="mt-2 flex flex-wrap items-center gap-2">
        <label>Discipline <select aria-label="Discipline" className={field} value={draft.recognition?.discipline ?? resolvedDraft?.discipline ?? 'unknown'} disabled={previewing}
          onChange={e=>patchRecognition({ discipline: e.target.value as EngineeringDiscipline })}>
          {ENGINEERING_DISCIPLINES.map(d=><option key={d} value={d}>{optionLabel(d)}</option>)}
        </select></label>
        <button className={button} type="button" disabled={previewing || drawing || !selected} onClick={()=>void handleSuggestPurpose()}>Suggest purpose</button>
        {suggestion && <span role="status" className="inline-flex items-center gap-1 rounded border border-sky-400 px-1.5 py-0.5">
          Hint: {PURPOSE_LABELS[suggestion.purpose]}
          <button type="button" className="underline" onClick={()=>{
            patchRecognition({
              purpose: suggestion.purpose,
              ...(suggestion.discipline ? { discipline: suggestion.discipline } : {}),
              ...(suggestion.representation ? { representation: suggestion.representation } : {}),
            }, {
              ...(suggestion.view ? { view: suggestion.view } : {}),
              ...(suggestion.ocrProfile ? { ocrProfile: suggestion.ocrProfile } : {}),
            });
            setSuggestion(undefined);
          }}>Apply suggestion</button>
        </span>}
        <button className={button} type="button" disabled={!canRun || !savedSelection}
          onClick={handleDuplicateRegion}>Duplicate region</button>
        <button className={button} type="button" disabled={previewing || stale} onClick={()=>{
          try {
            const persisted=rows.some(r=>r.id===draft.id);
            if(persisted) removeSourceRegion(current.owner,draft.id);
            setDraft(undefined);stopDrawing();setError('');setNotice(persisted?'Region removed.':'Rectangle discarded.');
          }
          catch(reason) { setError(reason instanceof Error ? reason.message : 'Region could not be removed.'); }
        }}>Remove region</button>
        {draft.recognition && <button className={button} type="button" disabled={previewing}
          onClick={()=>setDraft(prev=>prev?resetRegionRecognitionField(prev,'purpose'):prev)}>Reset recognition</button>}
        {(draft.view==='assembly-section' || activePurpose==='piping' || activePurpose==='mixed' || activePurpose==='schematic' || activePurpose==='structural' || activePurpose==='equipment' || activePurpose==='general-cad' || activePurpose==='dimensions' || activePurpose==='coordinates') && <div className="w-full flex flex-wrap gap-2 items-center border-t pt-1">
          <label>Source <select aria-label="Recognition source" className={field} value={draft.recognition?.source ?? 'auto'} disabled={previewing}
            onChange={e=>patchRecognition({ source: e.target.value as RecognitionSource })}>
            {RECOGNITION_SOURCES.map(s=><option key={s} value={s}>{optionLabel(s)}</option>)}
          </select></label>
          {(activePurpose==='piping' || activePurpose==='mixed' || activePurpose==='structural') && <label>Scale basis
            <select aria-label="Scale basis" className={field} value={draft.recognition?.scaleBasis ?? (draft.scale as RecognitionScaleBasis)} disabled={previewing}
              onChange={e=>{
                const sb=e.target.value as RecognitionScaleBasis;
                const mappedScale = sb === 'nts' || sb === 'scaled' || sb === 'unknown' ? sb : draft.scale;
                patchRecognition({ scaleBasis: sb }, { scale: mappedScale });
              }}>
              {RECOGNITION_SCALE_BASES.map(s=><option key={s} value={s}>{optionLabel(s)}</option>)}
            </select>
          </label>}
          {(draft.view==='assembly-section' || activePurpose==='piping' || activePurpose==='mixed') && <label>Representation
            <select aria-label="Representation" className={field} value={draft.recognition?.representation ?? 'auto'} disabled={previewing}
              onChange={e=>patchRecognition({ representation: e.target.value as RecognitionRepresentation })}>
              {RECOGNITION_REPRESENTATIONS.map(rep=><option key={rep} value={rep}>{optionLabel(rep)}</option>)}
            </select>
          </label>}
          {activePurpose==='schematic' && <label><input type="checkbox" checked={draft.recognition?.advanced?.schematicDashedSignals !== false}
            onChange={e=>patchAdvanced({ schematicDashedSignals: e.target.checked })} /> Dashed signals</label>}
          {(activePurpose==='dimensions' || activePurpose==='coordinates') && <label>Unit
            <select className={field} value={draft.recognition?.advanced?.dimensionUnit ?? 'mm'}
              onChange={e=>patchAdvanced({ dimensionUnit: e.target.value as RegionAdvancedSettings['dimensionUnit'] })}>
              {['mm','cm','m','in'].map(u=><option key={u} value={u}>{u}</option>)}
            </select>
          </label>}
          {PURPOSE_TARGETS[activePurpose].length > 0 && <div className="w-full flex flex-wrap gap-2 items-center">
            <span className="font-medium">Recognition targets:</span>
            {PURPOSE_TARGETS[activePurpose].map(t=>{
              const activeTargets = resolvedDraft?.targets ?? [];
              return <label key={t} className="inline-flex items-center gap-1">
                <input type="checkbox" checked={activeTargets.includes(t)} onChange={e=>{
                  const currentList = draft.recognition?.targets ?? [...activeTargets];
                  const nextList = e.target.checked ? [...new Set([...currentList, t])] : currentList.filter(x => x !== t);
                  patchRecognition({ targets: nextList });
                }} />{TARGET_LABELS[t]}
              </label>;
            })}
          </div>}
        </div>}
        {(activePurpose==='symbol-example' || activePurpose==='symbol-legend') && <div className="w-full flex flex-wrap gap-2 items-center border-t pt-1">
          <label>Symbol name <input className={field} value={draft.recognition?.symbolTemplate?.name ?? ''} placeholder={draft.name || 'Valve symbol'}
            onChange={e=>patchRecognition({ symbolTemplate: { name: e.target.value, componentType: draft.recognition?.symbolTemplate?.componentType ?? 'valve', ...draft.recognition?.symbolTemplate } })} /></label>
          <label>Component type <select className={field} value={draft.recognition?.symbolTemplate?.componentType ?? 'valve'}
            onChange={e=>patchRecognition({ symbolTemplate: { name: draft.recognition?.symbolTemplate?.name ?? draft.name, ...draft.recognition?.symbolTemplate, componentType: e.target.value } })}>
            {['valve','flange','reducer','elbow','tee','support','instrument','equipment','unknown'].map(c=><option key={c} value={c}>{optionLabel(c)}</option>)}
          </select></label>
          <label>Ports <input className={field+' w-14'} type="number" min={0} max={64} value={draft.recognition?.symbolTemplate?.portCount ?? 2}
            onChange={e=>patchRecognition({ symbolTemplate: { name: draft.recognition?.symbolTemplate?.name ?? draft.name, componentType: draft.recognition?.symbolTemplate?.componentType ?? 'valve', ...draft.recognition?.symbolTemplate, portCount: Number(e.target.value) } })} /></label>
          <label><input type="checkbox" checked={draft.recognition?.symbolTemplate?.allowRotation !== false}
            onChange={e=>patchRecognition({ symbolTemplate: { name: draft.recognition?.symbolTemplate?.name ?? draft.name, componentType: draft.recognition?.symbolTemplate?.componentType ?? 'valve', ...draft.recognition?.symbolTemplate, allowRotation: e.target.checked } })} /> Allow rotation</label>
          <label><input type="checkbox" checked={draft.recognition?.symbolTemplate?.allowReflection === true}
            onChange={e=>patchRecognition({ symbolTemplate: { name: draft.recognition?.symbolTemplate?.name ?? draft.name, componentType: draft.recognition?.symbolTemplate?.componentType ?? 'valve', ...draft.recognition?.symbolTemplate, allowReflection: e.target.checked } })} /> Allow reflection</label>
          <button type="button" className={button} disabled={!canRun} onClick={()=>void handleCaptureSymbolTemplate()}>Capture symbol template</button>
          {draft.recognition?.symbolTemplate?.segments?.length ? <span>Saved v{draft.recognition.symbolTemplate.version ?? 1} ({draft.recognition.symbolTemplate.ports?.length ?? 0} ports)</span> : null}
        </div>}
        {activePurpose==='exclusion' && <div className="w-full flex flex-wrap gap-2 items-center border-t pt-1">
          <span>Exclusion mask keeps underlying PDF geometry intact while omitting overlapping piping/symbol interpretation.</span>
          <label>Parent region <select aria-label="Parent region" className={field} value={draft.recognition?.parentRegionId ?? ''}
            onChange={e=>patchRecognition({ parentRegionId: e.target.value || undefined })}>
            <option value="">All intersecting primary regions</option>
            {rows.filter(r=>r.id!==draft.id).map(r=><option key={r.id} value={r.id}>{r.name}</option>)}
          </select></label>
        </div>}
        <details className="w-full">
          <summary>Recognition group &amp; related regions</summary>
          <div className="mt-1 flex flex-wrap gap-2 items-center">
            <label>Group <select aria-label="Group" className={field} value={draft.recognition?.groupId ?? ''}
              onChange={e=>patchRecognition({ groupId: e.target.value || undefined })}>
              <option value="">None</option>
              {recognitionGroups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}
            </select></label>
            <input className={field} value={groupNameInput} placeholder="New group name (e.g. ISO-01)" onChange={e=>setGroupNameInput(e.target.value)} />
            <button type="button" className={button} disabled={!savedSelection||!groupNameInput.trim()} onClick={()=>{
              if(!current||!savedSelection||!groupNameInput.trim())return;
              try{
                const grp=saveRecognitionGroup(current.owner,{id:'group-'+crypto.randomUUID(),name:groupNameInput.trim(),primaryRegionIds:[savedSelection.id],relatedRegions:[]});
                patchRecognition({groupId:grp.id});
                setGroupNameInput('');
                setNotice(`Created group "${grp.name}".`);
              }catch(reason){setError(reason instanceof Error?reason.message:String(reason));}
            }}>Create group</button>
            {draft.recognition?.groupId && <button type="button" className={button} onClick={()=>{
              if(!current||!draft.recognition?.groupId)return;
              removeRecognitionGroup(current.owner,draft.recognition.groupId);
              patchRecognition({groupId:undefined});
            }}>Remove group</button>}
            {allSavedRegions.some(r=>r.id!==draft.id) && <div className="w-full flex flex-wrap gap-2 items-center">
              <label>Relation role <select aria-label="Relation role" className={field} value={relationKindChoice} onChange={e=>setRelationKindChoice(e.target.value as RegionRelationshipKind)}>
                {REGION_RELATIONSHIP_KINDS.map(k=><option key={k} value={k}>{optionLabel(k)}</option>)}
              </select></label>
              <span>Related regions:</span>
              {allSavedRegions.filter(r=>r.id!==draft.id).map(other=>{
                const linked=draft.recognition?.relatedRegionIds?.includes(other.id)??false;
                return <label key={other.id} className="inline-flex items-center gap-1">
                  <input type="checkbox" checked={linked} onChange={e=>{
                    const prevList=draft.recognition?.relatedRegionIds??[];
                    const nextList=e.target.checked?[...new Set([...prevList,other.id])]:prevList.filter(x=>x!==other.id);
                    patchRecognition({relatedRegionIds:nextList.length?nextList:undefined});
                    if(current&&savedSelection&&draft.recognition?.groupId){
                      const existing=recognitionGroups.find(g=>g.id===draft.recognition?.groupId);
                      if(existing){
                        const nextRels=e.target.checked
                          ?[...existing.relatedRegions.filter(r=>r.regionId!==other.id),{regionId:other.id,relationship:relationKindChoice}]
                          :existing.relatedRegions.filter(r=>r.regionId!==other.id);
                        try{saveRecognitionGroup(current.owner,{...existing,primaryRegionIds:[...new Set([...existing.primaryRegionIds,savedSelection.id])],relatedRegions:nextRels});}
                        catch(reason){setError(reason instanceof Error?reason.message:String(reason));}
                      }
                    }
                  }} />{other.name} (p.{other.pageNumber})
                </label>;
              })}
            </div>}
          </div>
        </details>
        <details className="w-full">
          <summary>Advanced settings</summary>
          <div className="mt-1 flex flex-wrap gap-2 items-center">
            <label>Geometric tolerance (pt) <input aria-label="Geometric tolerance (pt)" className={field+' w-20'} type="number" step="0.05" min="0.01"
              value={draft.recognition?.advanced?.tolerancePt ?? ''} placeholder="0.35"
              onChange={e=>patchAdvanced({ tolerancePt: e.target.value ? Number(e.target.value) : undefined })} /></label>
            <label>NTS Auto Join (sheet mm) <input aria-label="NTS Auto Join (sheet mm)" className={field+' w-20'} type="number" step="1" min="0"
              value={draft.recognition?.advanced?.joinSheetMm ?? ''} placeholder="6"
              onChange={e=>patchAdvanced({ joinSheetMm: e.target.value ? Number(e.target.value) : undefined })} /></label>
            <label>Thick stroke (pt) <input className={field+' w-20'} type="number" step="0.2" min="0.1"
              value={draft.recognition?.advanced?.thickStrokePt ?? ''} placeholder="2"
              onChange={e=>patchAdvanced({ thickStrokePt: e.target.value ? Number(e.target.value) : undefined })} /></label>
            <label>OD min/max (pt) <input className={field+' w-16'} type="number" step="0.5" min="0.1"
              value={draft.recognition?.advanced?.minPairWidthPt ?? ''} placeholder="1"
              onChange={e=>patchAdvanced({ minPairWidthPt: e.target.value ? Number(e.target.value) : undefined })} /></label>
            <input aria-label="OD max pair width pt" className={field+' w-16'} type="number" step="1" min="0.5"
              value={draft.recognition?.advanced?.maxPairWidthPt ?? ''} placeholder="50"
              onChange={e=>patchAdvanced({ maxPairWidthPt: e.target.value ? Number(e.target.value) : undefined })} />
            <label>Layers <input className={field} placeholder="comma-separated"
              value={(draft.recognition?.advanced?.layers ?? []).join(', ')}
              onChange={e=>{
                const arr=e.target.value.split(',').map(v=>v.trim()).filter(Boolean);
                patchAdvanced({ layers: arr.length ? arr : undefined });
              }} /></label>
            <label><input type="checkbox" checked={draft.recognition?.advanced?.connectBranches !== false}
              onChange={e=>patchAdvanced({ connectBranches: e.target.checked })} /> Branch connection</label>
            <label><input type="checkbox" checked={draft.recognition?.advanced?.recognizeFittings !== false}
              onChange={e=>patchAdvanced({ recognizeFittings: e.target.checked })} /> Fitting recognition</label>
          </div>
        </details>
        <details className="w-full">
          <summary>Region presets</summary>
          <SourceRegionPresetControls disabled={previewing} settings={captureRegionPresetSettings(draft)}
            onApply={preset=>{setDraft(value=>value?applyRegionPreset(value,preset):value);setNotice('');setError('');}} />
        </details>
          </div>
        </details>
      </section>}
      {modes.map(({id})=><div key={id} id={tabsId+'-panel-'+id} role="tabpanel" aria-labelledby={tabsId+'-'+id}
        hidden={mode!==id} className={mode===id?'mb-2 flex flex-wrap items-center gap-2 rounded border p-2 text-xs':''}>
        {mode===id && id==='canvas' && <>
                    {!selected && <p className="w-full">Click Draw new region, then drag on the source page, or select a saved region.</p>}
          {takeoffGeometry && <p className="w-full">Select only the drawing geometry you want to add. Text and PDF markup are not imported. Imported outlines are not inferred pipe lengths.</p>}
          <details className="w-full" open={showCanvasTools} onToggle={event=>setShowCanvasTools(event.currentTarget.open)}>
            <summary className="cursor-pointer">More canvas tools</summary>
            <div className="mt-2 flex flex-wrap items-center gap-2">
          <label>Canvas output <select className={field} disabled={previewing}
            value={portOptions?.mode==='pipe'?(versionThreePipe?'pipe':'pipeAnnotations'):portOptions?.editableCanvasObjects?'editable':'linked'}
            onChange={event=>{
              const output=event.target.value;
              onPortOptionsChange({includeTextLabels:false,attachBranchLabels:false,...portOptions,
                mode:output==='pipe'||output==='pipeAnnotations'?'pipe':'cad',editableCanvasObjects:output==='editable',
                pipeOutput:output==='pipeAnnotations'?'annotations':'engineering'});
            }}>
            <option value="linked">Source-linked CAD Shapes</option>
            <option value="editable">Editable CAD Shapes</option>
            <option value="pipe">Pipe Runs · Engineering V3</option>
            <option value="pipeAnnotations">Place pipe runs as PDF annotations</option>
          </select></label>
          {portOptions?.selectedLayer && <button className={button} type="button" disabled={previewing}
            onClick={()=>onPortOptionsChange({...portOptions,selectedLayer:undefined})}>
            Clear layer filter ({portOptions.selectedLayer})
          </button>}
          {draft && <>
            <button className={button} type="button" disabled={previewing || drawing || !selected}
              onClick={()=>{if(selected)void run(selected,'preview');}}>
              Preview CAD Shapes
            </button>
            <button className={button} type="button" disabled={previewing || drawing || !selected}
              onClick={()=>{if(selected)void run(selected,'port');}}>Port selection/region</button>
            <button className={button} type="button" disabled={previewing || drawing || !selected || Boolean(ntsIssue)}
              onClick={()=>{if(selected && !ntsIssue)void run(selected,'nts');}}>Preview NTS Pipe Runs</button>
            {ntsIssue && selected && !isScaledPlanRegion(selected) && <span className="self-center">{ntsIssue}</span>}
          </>}
          <button type="button" className={button} disabled={!canRun}
            onClick={()=>{if(selected&&current){stopDrawing();setV3Region({region:selected,frame:current});}}}>Engineering V3</button>
          <button className={button} type="button" disabled={!current||previewing||drawing}
            onClick={openV3Page}>Engineering V3 · whole page</button>
            </div>
          </details>
            {savedSelection && isScaledPlanRegion(savedSelection) && <button className={button} type="button" disabled={previewing || drawing || stale}
              onClick={()=>{
                if (!fitsSourcePage(savedSelection.rect,current.width,current.height)) {setError('Region is outside this source page.');return;}
                stopDrawing();setError('');setPlanRegion(savedSelection);
              }}>{savedSelection.calibration?'Open calibrated plan':'Calibrate scaled plan'}</button>}
        </>}
        {mode===id && id==='mto' && <>
          <p className="w-full">{selected?'The same rectangle is selected.':'Select a saved region or draw a rectangle on the source PDF.'}
            {' '}Mark one complete ruled material table. Only checked rows with a verified Canvas link can be loaded.</p>
          <button type="button" className={button} disabled={!canRun} onClick={()=>{if(selected)setMtoRegion(selected);}}>
            Preview material table
          </button>
          <button type="button" className={button} onClick={onOpenMto}>Open existing MTO tools</button>
        </>}
        {mode===id && id==='ocr' && <>
          <p className="w-full">{selected
            ? 'Read the marked source area, then review the same crop in the OCR pane.'
            : 'Draw a rectangle or choose a saved source region.'}</p>
          {draft && <div className="w-full space-y-2">
            <label className="block">Read as
              <select className={`${field} mt-1 block max-w-full`} aria-describedby={`${tabsId}-ocr-help`}
                value={draft.ocrProfile??'clean-text'} disabled={previewing}
                onChange={e=>setDraft({...draft,ocrProfile:e.target.value as Draft['ocrProfile']})}>
                {REGION_OCR_PROFILES.map(value=><option key={value} value={value}>{guidedOcrLabels[value]}</option>)}
              </select>
            </label>
            <p id={`${tabsId}-ocr-help`}>{sourceOcrHelp[draft.ocrProfile??'clean-text']}</p>
            <label className="block">
              {draft.ocrProfile==='ruled-table'?'Cell image cleanup':'Image cleanup for this area'}
              <select className={`${field} mt-1 block max-w-full`} value={draft.imageCleanup ?? ''} disabled={previewing}
                onChange={event => {
                  const value = event.currentTarget.value;
                  setDraft({...draft, imageCleanup:isOcrRegionImageCleanup(value) ? value : undefined});
                }}>
                <option value="">Automatic</option>
                {Object.entries(OCR_AREA_CLEANUP_CHOICES).map(([value,label])=>(
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            {draft.ocrProfile==='ruled-table'&&<p>The grid uses original pixels. Cleanup applies to cell readings.</p>}
            <button className={`${button} font-semibold`} type="button" disabled={!canRun} onClick={()=>{
              if(selected && current) {
                setError('');setNotice('');
                setOcrReview({region:selected,frame:current});
              }
            }}>Recognize area</button>
          </div>}
          <div className="w-full space-y-1 border-t pt-2">
            <button className={button} type="button" disabled={!data.regions?.length||previewing||stale||drawing}
              onClick={()=>{stopDrawing();setError('');setBatchReview(true);}}>Batch OCR review</button>
            <p>Save each source region with its own Read as choice to review several together.</p>
          </div>
        </>}
      </div>)}
    </>}
  </section>;
}
