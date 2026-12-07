import { create } from 'zustand';
import type { PdfAnnotation, ScaleCalibration } from '@/core/annotations/types';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import {
  checkEngineeringBudget, checkEngineeringProjectSize, toEngineeringObject, validateEngineeringCalibration,
  type EngineeringData, type EngineeringObject, type EngineeringOrigin, type EngineeringProjectV1,
} from './projectCodec';

import {
  detectAndResolveGroupCycles, duplicateSourceRegionDraft, isScaledPlanRegion, MAX_RECOGNITION_GROUPS, MAX_SOURCE_REGIONS,
  parseRecognitionGroups, parseSourceRegion, parseSourceRegionCalibration, sameSourceRegionBasis,
  syncRegionGroupLinks, type RecognitionGroup, type SourceRegion, type SourceRegionCalibration,
} from './sourceRegions';

const EMPTY: EngineeringData = { objects:[], calibrations:{} };
const INVALID = 'Canvas/MTO data belongs to an earlier PDF revision. It was not attached to the changed drawing.';
const HISTORY_LIMIT = 8;

type State = {
  generation:number; bytes:Uint8Array|null;
  current:EngineeringData; previous:readonly EngineeringData[];
  zipSnapshot:EngineeringData;
  traceOwner:DocumentMutationOwner|null;
};
export const useEngineeringStore = create<State>(() => ({ generation:-1, bytes:null, current:EMPTY, previous:[], zipSnapshot:EMPTY, traceOwner:null }));
export const currentPdfSourceBytes = () => {
  const { workingBytes, originalBytes } = useSessionStore.getState();
  return workingBytes ?? originalBytes;
};
function matches(state:State, bytes:Uint8Array|null|undefined, generation=getDocumentSessionGeneration()) {
  return !!bytes && state.generation===generation && state.bytes===bytes;
}
export function captureEngineeringData(bytes:Uint8Array|null|undefined): EngineeringData|undefined {
  const s=useEngineeringStore.getState();
  return matches(s, bytes) && hasData(s.current) ? s.current : undefined;
}
function hasData(data:EngineeringData) {
  return data.objects.length > 0 || Object.keys(data.calibrations).length > 0
    || Boolean(data.regions?.length) || Boolean(data.recognitionGroups?.length);
}
export function engineeringDataStale(bytes:Uint8Array|null|undefined) {
  const s=useEngineeringStore.getState();
  return s.generation===getDocumentSessionGeneration() && !matches(s, bytes) && hasData(s.current);
}
export function useEngineeringData(): EngineeringData {
  const bytes=useSessionStore(s=>s.workingBytes ?? s.originalBytes);
  const generation=useSessionStore(getDocumentSessionGeneration);
  return useEngineeringStore(state=>matches(state,bytes,generation) ? state.current : EMPTY);
}
export function hasEngineeringProjectChanges(state:State,generation:number):boolean {
  return state.generation===generation && state.current!==state.zipSnapshot
    && (hasData(state.current) || hasData(state.zipSnapshot));
}

/** Mark exactly the serialized version, not edits made while packing the ZIP. */
export function noteEngineeringProjectZipHandoff(
  generation:number,bytes:Uint8Array|null|undefined,snapshot:EngineeringData|undefined,
):void {
  const state=useEngineeringStore.getState();
  if (generation!==getDocumentSessionGeneration() || bytes!==currentPdfSourceBytes() || !matches(state,bytes,generation)) return;
  useEngineeringStore.setState({zipSnapshot:snapshot??EMPTY});
}

/** Install the exact revision-bound engineering snapshot, including an empty after-state. */
export function bindEngineeringRevision(data:EngineeringData|null,bytes:Uint8Array|null){
  useEngineeringStore.setState({generation:getDocumentSessionGeneration(),bytes,current:data??EMPTY,previous:[],zipSnapshot:EMPTY,traceOwner:null});
}

export function restoreEngineeringProject(project?:EngineeringProjectV1) {
  const current=project ? { objects:project.objects, calibrations:project.calibrations,
    ...(project.regions?.length ? {regions:project.regions} : {}),
    ...(project.recognitionGroups?.length ? {recognitionGroups:project.recognitionGroups} : {}) } : EMPTY;
  useEngineeringStore.setState({generation:getDocumentSessionGeneration(),bytes:currentPdfSourceBytes(),
    current,previous:[],zipSnapshot:current,traceOwner:null});
}

function base(owner:DocumentMutationOwner) {
  const state=useEngineeringStore.getState(), bytes=currentPdfSourceBytes();
  if (!bytes || !isDocumentMutationOwnerCurrent(owner)) throw new Error('The PDF changed before the Canvas/MTO operation finished.');
  if (engineeringDataStale(bytes)) throw new Error(INVALID);
  return { bytes, current:matches(state,bytes) ? state.current : EMPTY, previous:matches(state,bytes) ? state.previous : [] };
}

function write(owner:DocumentMutationOwner, updater:(prior:EngineeringData)=>EngineeringData) {
  const {bytes,current,previous}=base(owner);
  const next=updater(current);
  if (next===current) return;
  checkEngineeringBudget(next.objects);
  checkEngineeringProjectSize(next);
  const state=useEngineeringStore.getState();
  useEngineeringStore.setState({generation:owner.generation,bytes,current:next,
    zipSnapshot:matches(state,bytes,owner.generation)?state.zipSnapshot:EMPTY,
    previous:[...previous.slice(1-HISTORY_LIMIT),current]});
}
function validPage(owner:DocumentMutationOwner,page:number) {
  const count=owner.session.pageGraph?.pages.length ?? owner.session.pageCount;
  if (!Number.isInteger(page) || page<1 || page>count) throw new Error('Canvas/MTO geometry has an invalid PDF page reference.');
}

export function addEngineeringObjects(owner:DocumentMutationOwner, input:readonly PdfAnnotation[], origin:EngineeringOrigin): EngineeringObject[] {
  const added=input.map(annotation=>{
    validPage(owner,annotation.pageNumber);
    return toEngineeringObject(annotation,`eng-${crypto.randomUUID()}`,origin);
  });
  write(owner,prior=>added.length ? {...prior,objects:[...prior.objects,...added]} : prior);
  return added;
}

/** Explicit snapshot transfer; update existing lineage instead of counting a second copy. */
export function transferCadSnapshot(owner:DocumentMutationOwner,input:PdfAnnotation):EngineeringObject{
  validPage(owner,input.pageNumber);
  const pathId=input.data.cadSourcePathId;
  if(typeof pathId!=='string'||!pathId)throw Error('Missing native CAD lineage.');
  let saved:EngineeringObject|undefined;
  write(owner,prior=>{
    const matches=prior.objects.filter(o=>o.pageNumber===input.pageNumber&&o.data.cadSourcePathId===pathId);
    if(matches.length>1)throw Error('Multiple existing transfers of this path.');
    const old=matches[0];
    // Page calibration takes precedence in existing coordinate/quantity consumers.
    const scale=prior.calibrations[input.pageNumber];
    if(input.data.isPipeRun&&scale&&Math.abs(scale.scaleRatio-Number(input.data.dimensionScale))>1e-8*Math.max(1,scale.scaleRatio))
      throw Error('Page and region scales differ. Keep this region as 2D geometry until the scale basis is consistent.');
    saved=toEngineeringObject({...input,createdAt:old?.createdAt??Date.now(),updatedAt:Date.now()},old?.id??'eng-'+crypto.randomUUID(),'trace');
    return {...prior,objects:old?prior.objects.map(o=>o.id===old.id?saved!:o):[...prior.objects,saved]};
  });
  return saved!;
}

export function editEngineeringObjects(owner:DocumentMutationOwner, patches:readonly {id:string; patch:Partial<PdfAnnotation>}[]) {
  write(owner,prior=>{
    if (!patches.length) return prior;
    const byId=new Map(patches.map(p=>[p.id,p.patch]));
    const ids=new Set(prior.objects.map(o=>o.id));
    if (byId.size!==patches.length || patches.some(p=>!ids.has(p.id))) {
      throw new Error('PDF markup is read-only here. Apply changes only to Canvas/MTO rows.');
    }
    return {...prior,objects:prior.objects.map(item=>{
      const patch=byId.get(item.id);
      return patch ? toEngineeringObject({...item,rect:patch.rect??item.rect,data:{...item.data,...patch.data},updatedAt:Date.now()},item.id,item.origin):item;
    })};
  });
}

export function setEngineeringCalibration(owner:DocumentMutationOwner, page:number, calibration:ScaleCalibration, scope:'page'|'all') {
  const data=validateEngineeringCalibration(calibration);
  validPage(owner,page);
  const count=owner.session.pageGraph?.pages.length ?? owner.session.pageCount;
  if (scope==='all' && count>20_000) throw new Error('Use page-specific calibration for this document.');
  write(owner,prior=>({...prior,calibrations:{...prior.calibrations,...(scope==='all'
    ? Object.fromEntries(Array.from({length:count},(_,i)=>[i+1,data])) : {[page]:data})}}));
}

export function saveSourceRegion(owner:DocumentMutationOwner, input:SourceRegion) {
  const pageId = input.pageId ?? owner.session.pageGraph?.pages[input.pageNumber - 1]?.pageId;
  let region = parseSourceRegion({...input, ...(pageId ? { pageId } : {}), calibration:undefined});
  if (region.recognition && (region.recognition.parentRegionId === region.id || region.recognition.relatedRegionIds?.includes(region.id))) {
    const rec = { ...region.recognition };
    if (rec.parentRegionId === region.id) delete rec.parentRegionId;
    if (rec.relatedRegionIds?.includes(region.id)) {
      const next = rec.relatedRegionIds.filter(id => id !== region.id);
      if (next.length) rec.relatedRegionIds = next; else delete rec.relatedRegionIds;
    }
    region = { ...region, recognition: rec };
  }
  let saved=region;
  validPage(owner, region.pageNumber);
  write(owner, prior => {
    const regions = prior.regions ?? [];
    const previous=regions.find(item=>item.id===region.id);
    if (previous) {
      if (previous.calibration && sameSourceRegionBasis(previous,region)) saved={...region,calibration:previous.calibration};
      return {...prior, regions: regions.map(item => item.id === region.id ? saved : item)};
    }
    if (regions.length >= MAX_SOURCE_REGIONS) throw new Error('Source region limit reached.');
    return {...prior, regions: [...regions, region]};
  });
  return saved;
}

export function saveSourceRegionCalibration(owner:DocumentMutationOwner, current:SourceRegion, input:SourceRegionCalibration) {
  if (!isScaledPlanRegion(current)) throw new Error('Calibration requires an explicitly scaled plan.');
  const calibration=parseSourceRegionCalibration(current.rect,input);
  const saved={...current,calibration};
  write(owner,prior=>{
    if (!prior.regions?.includes(current)) throw new Error('The saved region changed. Reopen calibration and capture the dimensions again.');
    return {...prior,regions:prior.regions.map(item=>item===current?saved:item)};
  });
  return saved;
}

export function duplicateSourceRegion(owner:DocumentMutationOwner, id:string): SourceRegion | undefined {
  let created: SourceRegion | undefined;
  write(owner, prior => {
    const source = prior.regions?.find(item => item.id === id);
    if (!source) return prior;
    const regions = prior.regions ?? [];
    if (regions.length >= MAX_SOURCE_REGIONS) throw new Error('Source region limit reached.');
    created = parseSourceRegion(duplicateSourceRegionDraft(source));
    return { ...prior, regions: [...regions, created] };
  });
  return created;
}

export function saveRecognitionGroup(owner:DocumentMutationOwner, input:RecognitionGroup): RecognitionGroup {
  let saved!: RecognitionGroup;
  write(owner, prior => {
    const validIds = new Set((prior.regions ?? []).map(r => r.id));
    const [parsed] = parseRecognitionGroups([input], validIds);
    if (!parsed) throw new Error('Invalid recognition group.');
    const selfOverlap = parsed.primaryRegionIds.find(pid =>
      parsed.relatedRegions.some(rel => rel.regionId === pid && rel.relationship !== 'alternate-view'),
    );
    if (selfOverlap) throw new Error(`Region "${selfOverlap}" cannot depend on itself in group "${parsed.name}".`);
    saved = {
      ...parsed,
      relatedRegions: parsed.relatedRegions.map(rel => ({
        ...rel,
        id: rel.id ?? `rel-${crypto.randomUUID()}`,
      })),
    };
    const groups = prior.recognitionGroups ?? [];
    const exists = groups.some(g => g.id === saved.id);
    if (!exists && groups.length >= MAX_RECOGNITION_GROUPS) throw new Error('Recognition group limit reached.');
    const nextGroups = exists ? groups.map(g => g.id === saved.id ? saved : g) : [...groups, saved];
    const syncedRegions = prior.regions ? syncRegionGroupLinks(prior.regions, nextGroups) : undefined;
    // Validate cycle safety so callers never store broken dependency graphs.
    detectAndResolveGroupCycles(syncedRegions ?? [], nextGroups);
    return {
      ...prior,
      ...(syncedRegions ? { regions: syncedRegions } : {}),
      recognitionGroups: nextGroups,
    };
  });
  return saved;
}

export function removeRecognitionGroup(owner:DocumentMutationOwner, id:string) {
  write(owner, prior => {
    if (!prior.recognitionGroups?.some(g => g.id === id)) return prior;
    const nextGroups = prior.recognitionGroups.filter(g => g.id !== id);
    const nextRegions = prior.regions?.map(r => {
      if (r.recognition?.groupId !== id) return r;
      const rec = { ...r.recognition };
      delete rec.groupId;
      return { ...r, recognition: rec };
    });
    return {
      ...prior,
      ...(nextRegions ? { regions: nextRegions } : {}),
      recognitionGroups: nextGroups.length ? nextGroups : undefined,
    };
  });
}

export function removeSourceRegion(owner:DocumentMutationOwner, id:string) {
  write(owner, prior => {
    if (!prior.regions?.some(item => item.id === id)) return prior;
    const regions = prior.regions
      .filter(item => item.id !== id)
      .map(item => {
        if (!item.recognition) return item;
        const rel = item.recognition.relatedRegionIds?.filter(rid => rid !== id);
        const parentMatches = item.recognition.parentRegionId === id;
        if (rel?.length === item.recognition.relatedRegionIds?.length && !parentMatches) return item;
        const rec = { ...item.recognition };
        if (rel?.length) rec.relatedRegionIds = rel; else delete rec.relatedRegionIds;
        if (parentMatches) delete rec.parentRegionId;
        return { ...item, recognition: rec };
      });
    const recognitionGroups = prior.recognitionGroups
      ?.map(group => ({
        ...group,
        primaryRegionIds: group.primaryRegionIds.filter(rid => rid !== id),
        relatedRegions: group.relatedRegions.filter(rel => rel.regionId !== id),
      }))
      .filter(group => group.primaryRegionIds.length > 0 || group.relatedRegions.length > 0);
    return {
      ...prior,
      regions,
      ...(recognitionGroups?.length ? { recognitionGroups } : { recognitionGroups: undefined }),
    };
  });
}

export function undoEngineeringBatch() {
  const bytes=currentPdfSourceBytes(), s=useEngineeringStore.getState();
  if (!matches(s,bytes) || !s.previous.length) return;
  useEngineeringStore.setState({current:s.previous.at(-1)!,previous:s.previous.slice(0,-1)});
}

export function beginEngineeringTrace(owner:DocumentMutationOwner) {
  base(owner);
  useEngineeringStore.setState({traceOwner:owner});
}
export function finishEngineeringTrace(annotation:PdfAnnotation): EngineeringObject|null {
  const {traceOwner}=useEngineeringStore.getState();
  if (!traceOwner || annotation.type!=='perimeter-takeoff') return null;
  useEngineeringStore.setState({traceOwner:null});
  return addEngineeringObjects(traceOwner,[annotation],'trace')[0];
}
export function cancelEngineeringTrace() {
  if (useEngineeringStore.getState().traceOwner) useEngineeringStore.setState({traceOwner:null});
}
