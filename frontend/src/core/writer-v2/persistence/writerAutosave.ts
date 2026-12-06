import { useSessionStore } from '@/core/session/store';
import { hasPublishedWriterProjectForSession } from './writerProjectPublication';
import { useWriterV2Store } from '../writerV2Store';
import { loadWriterSessionFromPersistence, saveWriterSessionToPersistence } from './writerPersistenceController';
import { writerRecoveryStorage } from './writerRecoveryStorage';
import { captureWriterPersistenceOwner, isWriterPersistenceOwnerCurrent, mayLoadWriterDocument, runWriterPersistenceMutation, waitForWriterPersistenceMutations } from './writerPersistenceOwner';
import {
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

export function resolveCurrentWriterFingerprint(): string | null {
  const writer = useWriterV2Store.getState();
  const session = useSessionStore.getState();

  return writer.currentDocumentFingerprint ??
    session.documentKey ??
    session.fileName ??
    null;
}
