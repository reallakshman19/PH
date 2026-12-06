import { useSessionStore } from '@/core/session/store';
import { hasPublishedWriterProjectForSession } from './writerProjectPublication';
import { useWriterV2Store } from '../writerV2Store';
import { loadWriterSessionFromPersistence, saveWriterSessionToPersistence } from './writerPersistenceController';
import { writerRecoveryStorage, type WriterRecoveryStorage } from './writerRecoveryStorage';
import { useToastStore } from '@/core/toast/store';
import { captureWriterPersistenceOwner, isWriterPersistenceOwnerCurrent, mayLoadWriterDocument, runWriterPersistenceMutation, waitForWriterPersistenceMutations } from './writerPersistenceOwner';
import {
  createWriterDocumentRecord,
  type WriterDocumentRecordV2,
  type WriterPersistenceAdapterV2,
} from './indexedDbWriterStore';
import { resolveWriterPersistenceAdapter } from './writerPersistenceRuntime';

export interface WriterAutosaveResult {
  changed: boolean;
  documentFingerprint: string | null;
  persistedAt: string | null;
  message: string;
}

export interface WriterDraftLoadResult {
  found: boolean;
  documentFingerprint: string;
  document: WriterDocumentRecordV2 | null;
  assetCount: number;
}

export interface WriterRecoverResult {
  changed: boolean;
  message: string;
}

/**
 * Persists the current Writer V2 document and image assets to browser storage.
 * Inputs: optional persistence adapter and explicit force flag.
 * Output: truthful primary or independent recovery status.
 */
export async function autosaveCurrentWriterDraft(
  adapter?: WriterPersistenceAdapterV2,
  options?: {
    force?: boolean;
  },
): Promise<WriterAutosaveResult> {
  const persistence = adapter ?? resolveWriterPersistenceAdapter();
  const writer = useWriterV2Store.getState();
  const documentFingerprint = resolveCurrentWriterFingerprint();

  if (!documentFingerprint) {
    return {
      changed: false,
      documentFingerprint: null,
      persistedAt: null,
      message: 'No open document available for Writer autosave.',
    };
  }

  if (!options?.force && !writer.dirty) {
    return {
      changed: false,
      documentFingerprint,
      persistedAt: writer.lastPersistedAt,
      message: 'Writer autosave skipped because there are no changes.',
    };
  }

  const persistedAt = new Date().toISOString();

  const result=await saveWriterSessionToPersistence(documentFingerprint, persistence, writer, persistedAt);

  return {
    changed: true,
    documentFingerprint,
    persistedAt:result.savedAt,
    message: result.storage==='recovery'
      ? `Writer retained ${writer.elements.length} object(s) and their assets in independent local recovery. Primary save remains pending.`
      : `Writer autosaved ${writer.elements.length} object(s).`,
  };
}

export async function loadWriterDraftForCurrentDocument(
  adapter?: WriterPersistenceAdapterV2,
): Promise<WriterDraftLoadResult | null> {
  const persistence = adapter ?? resolveWriterPersistenceAdapter();
  const documentFingerprint = resolveCurrentWriterFingerprint();

  if (!documentFingerprint || hasPublishedWriterProjectForSession(documentFingerprint)) {
    return null;
  }

  const owner = captureWriterPersistenceOwner();
  if (!mayLoadWriterDocument(owner, documentFingerprint)) return null;
  await waitForWriterPersistenceMutations(documentFingerprint);
  if (!isWriterPersistenceOwnerCurrent(owner)) return null;
  let document:WriterDocumentRecordV2|null=null;
  let assetCount=0;
  let primaryError:unknown;
  try{
    document=await persistence.loadDocument(documentFingerprint);
    assetCount=(await persistence.listAssets(documentFingerprint)).length;
  }catch(cause){primaryError=cause;}
  const draft=await writerRecoveryStorage.read(documentFingerprint).catch(()=>null);
  if(draft&&(primaryError||(draft.baselineKnown&&JSON.stringify(document)===JSON.stringify(draft.baseline))
    ||JSON.stringify(document)===JSON.stringify(draft.record))){
    document=draft.record;assetCount=Math.max(assetCount,draft.assets.length);
  }else if(primaryError)throw primaryError;
  if (!isWriterPersistenceOwnerCurrent(owner)) return null;

  return {
    found: Boolean(document),
    documentFingerprint,
    document,
    assetCount,
  };
}

export async function recoverWriterDraftForCurrentDocument(
  adapter?: WriterPersistenceAdapterV2,
): Promise<WriterRecoverResult> {
  const persistence = adapter ?? resolveWriterPersistenceAdapter();
  const documentFingerprint = resolveCurrentWriterFingerprint();

  if (!documentFingerprint) {
    return {
      changed: false,
      message: 'No open document available for Writer recovery.',
    };
  }

  if (hasPublishedWriterProjectForSession(documentFingerprint)) return { changed: false, message: 'Explicit Writer project already opened; older browser recovery is not applied.' };
  const owner = captureWriterPersistenceOwner();
  const stale = (): WriterRecoverResult => ({ changed: false, message: 'Writer recovery cancelled: document or draft changed.' });
  if (!mayLoadWriterDocument(owner, documentFingerprint)) return stale();
  await waitForWriterPersistenceMutations(documentFingerprint);
  if (!isWriterPersistenceOwnerCurrent(owner)) return stale();
  const result=await loadWriterSessionFromPersistence(documentFingerprint,persistence,
    ()=>false,writerRecoveryStorage,{onlyIfFound:true});
  if(!result.loaded)return {changed:false,message:'No Writer draft found for this document, or recovery cancelled.'};
  return {
    changed:true,
    message:result.recovered
      ? `Recovered ${result.elements.length} Writer object(s) from independent local storage. Primary save remains pending.`
      : `Recovered ${result.elements.length} Writer object(s).`,
  };
}

export async function discardWriterDraftForCurrentDocument(
  adapter?: WriterPersistenceAdapterV2,
): Promise<WriterRecoverResult> {
  const persistence = adapter ?? resolveWriterPersistenceAdapter();
  const documentFingerprint = resolveCurrentWriterFingerprint();

  if (!documentFingerprint) {
    return {
      changed: false,
      message: 'No open document available for Writer draft discard.',
    };
  }

  const owner = captureWriterPersistenceOwner();
  if (!mayLoadWriterDocument(owner, documentFingerprint)) {
    return { changed: false, message: 'Writer discard rejected: document changed.' };
  }
  const changed = await runWriterPersistenceMutation(documentFingerprint, async () => {
    if (!isWriterPersistenceOwnerCurrent(owner)) return false;
    const assets = await persistence.listAssets(documentFingerprint);
    if (!isWriterPersistenceOwnerCurrent(owner)) return false;
    const draft=await writerRecoveryStorage.read(documentFingerprint).catch(()=>null);
    if(!isWriterPersistenceOwnerCurrent(owner))return false;
    await persistence.deleteDocument(documentFingerprint);
    for (const asset of assets) {
      if (asset.documentFingerprint === documentFingerprint) await persistence.deleteAsset(asset.id, documentFingerprint);
    }
    if(draft)await writerRecoveryStorage.clearIfCurrent(draft);
    return true;
  });
  if (!changed) return { changed: false, message: 'Writer discard cancelled: document or draft changed.' };

  return {
    changed: true,
    message: 'Discarded saved Writer draft for this document.',
  };
}

export interface WriterArchivedDraftSummary {
  name:string;
  updatedAt:string;
  elementCount:number;
  assetCount:number;
}

export async function listWriterArchivedDraftsForCurrentDocument(recovery:WriterRecoveryStorage=writerRecoveryStorage):Promise<WriterArchivedDraftSummary[]>{
  const key=resolveCurrentWriterFingerprint();
  if(!key||!recovery.list)return [];
  const owner=captureWriterPersistenceOwner();
  if(!mayLoadWriterDocument(owner,key))return [];
  const result=await recovery.list(key);
  if(!isWriterPersistenceOwnerCurrent(owner))return [];
  if(result.warnings.length)useToastStore.getState().addToast({type:'info',title:'Some Writer recovery records unavailable',message:result.warnings.join('; '),duration:10000});
  return result.records.map(({name,value})=>({name,updatedAt:value.record.updatedAt,elementCount:value.record.elements.length,assetCount:value.assets.length}))
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.name.localeCompare(b.name));
}

/** Explicit restore of a selected local claim. Preserve the current editable
 * version independently before replacing the live model. Primary storage is
 * left untouched until the normal Writer save path runs. */
export async function restoreWriterArchivedDraftForCurrentDocument(
  archiveName:string,
  recovery:WriterRecoveryStorage=writerRecoveryStorage,
  adapter:WriterPersistenceAdapterV2=resolveWriterPersistenceAdapter(),
):Promise<WriterRecoverResult>{
  const key=resolveCurrentWriterFingerprint();
  const owner=captureWriterPersistenceOwner();
  const stale=()=>!isWriterPersistenceOwnerCurrent(owner);
  if(!key||!recovery.list||!mayLoadWriterDocument(owner,key))return {changed:false,message:'No matching Writer recovery session.'};
  return runWriterPersistenceMutation(key,async()=>{
    if(stale())return {changed:false,message:'Writer document changed; archive retained.'};
    const inventory=await recovery.list!(key);
    const selected=inventory.records.find(record=>record.name===archiveName)?.value;
    if(!selected||selected.documentFingerprint!==key||selected.record.documentFingerprint!==key
      ||selected.record.elements.some(e=>e.documentFingerprint!==key)||selected.assets.some(a=>a.documentFingerprint!==key))
      return {changed:false,message:'Selected Writer archive is unavailable or belongs to another document.'};
    const required=new Set(selected.record.elements.flatMap(e=>e.assetIds??[]));
    for(const asset of selected.assets)required.delete(asset.id);
    if(required.size)return {changed:false,message:'Selected archive is missing '+required.size+' image asset(s); it remains available for recovery.'};
    let baseline:WriterDocumentRecordV2|null=null;
    let baselineKnown=false;
    try{baseline=await adapter.loadDocument(key);baselineKnown=true;}catch{/* preserve live content independently */}
    const previous=owner.writer;
    if(previous.elements.length||previous.assetRecords.length||previous.dirty){
      if(!recovery.archive)return {changed:false,message:'Current Writer content remains open; independent archive storage is unavailable.'};
      try{
        await recovery.archive({version:1,documentFingerprint:key,baselineKnown,baseline,
          record:createWriterDocumentRecord(key,previous.elements.map(e=>({...e,documentFingerprint:key})),new Date().toISOString()),
          assets:previous.assetRecords.map(a=>({...a,documentFingerprint:key}))});
      }catch(cause){return {changed:false,message:'Current Writer content remains open; could not retain the prior version: '+String(cause)};}
    }
    if(stale())return {changed:false,message:'Writer document changed; both recovery versions retained.'};
    const copy=structuredClone(selected);
    useWriterV2Store.getState().hydrateWriterSession({documentFingerprint:key,elements:copy.record.elements,assetRecords:copy.assets,
      documentMeta:previous.documentMeta?.mode==='blankDocument'?previous.documentMeta:null,persistedAt:null});
    useWriterV2Store.setState({dirty:true});
    useSessionStore.getState().setDirty(true);
    return {changed:true,message:'Restored '+copy.record.elements.length+' Writer object(s) and '+copy.assets.length+' asset(s). Prior version retained; save normally to persist this selection.'};
  });
}

export function resolveCurrentWriterFingerprint(): string | null {
  const writer = useWriterV2Store.getState();
  const session = useSessionStore.getState();

  return writer.currentDocumentFingerprint ??
    session.documentKey ??
    session.fileName ??
    null;
}
