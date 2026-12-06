import {
  createWriterDocumentRecord,
  type WriterAssetRecordV2,
  type WriterPersistenceAdapterV2,
  type WriterDocumentRecordV2,
} from './indexedDbWriterStore';
import { writerRecoveryStorage, type WriterRecoveryStorage, type WriterRecoverySnapshot } from './writerRecoveryStorage';
import { warn } from '@/core/logger/service';
import { useToastStore } from '@/core/toast/store';
import type { WriterElementV2 } from '../types';
import { normalizeWriterPageAnchors } from '../writerPageAnchor';
import { useSessionStore } from '@/core/session/store';
import { captureWriterPersistenceOwner, isWriterPersistenceOwnerCurrent, mayLoadWriterDocument, ownsWriterSnapshot, runWriterPersistenceMutation, waitForWriterPersistenceMutations } from './writerPersistenceOwner';
import {
  useWriterV2Store,
  type WriterV2StoreState,
} from '../writerV2Store';

export interface WriterPersistenceLoadResult {
  documentFingerprint: string;
  elements: WriterElementV2[];
  assetRecords: WriterAssetRecordV2[];
  loaded: boolean;
  updatedAt: string | null;
  recovered?: boolean;
}

export interface WriterPersistenceSaveResult {
  documentFingerprint: string;
  elementCount: number;
  assetCount: number;
  savedAt: string;
  storage?: 'primary'|'recovery';
}

export async function loadWriterSessionFromPersistence(
  documentFingerprint: string,
  adapter: WriterPersistenceAdapterV2,
  isCancelled: () => boolean = () => false,
  recovery:WriterRecoveryStorage=writerRecoveryStorage,
  options:{onlyIfFound?:boolean}={},
): Promise<WriterPersistenceLoadResult> {
  const owner = captureWriterPersistenceOwner();
  const stale = () => isCancelled() || !mayLoadWriterDocument(owner, documentFingerprint) || !isWriterPersistenceOwnerCurrent(owner);
  const skipped = (): WriterPersistenceLoadResult => ({ documentFingerprint, elements: [], assetRecords: [], loaded: false, updatedAt: null });
  if (stale()) return skipped();
  await waitForWriterPersistenceMutations(documentFingerprint);
  if (stale()) return skipped();
  let documentRecord:WriterDocumentRecordV2|null=null;
  let assetRecords:WriterAssetRecordV2[]=[];
  let primaryError:unknown;
  let recovered=false;
  try{
    [documentRecord,assetRecords]=await Promise.all([adapter.loadDocument(documentFingerprint),adapter.listAssets(documentFingerprint)]);
  }catch(cause){primaryError=cause;}
  const draft=await recovery.read(documentFingerprint).catch(cause=>{
    warn('writer','Writer recovery read unavailable',{documentFingerprint,reason:String(cause)});return null;
  });
  if(stale())return skipped();
  if(draft){
    const matches=draft.baselineKnown&&JSON.stringify(documentRecord)===JSON.stringify(draft.baseline);
    const alreadyPublished=JSON.stringify(documentRecord)===JSON.stringify(draft.record);
    if(primaryError||matches||alreadyPublished){
      const primaryRecord=documentRecord;
      const primaryAssets=assetRecords;
      documentRecord=draft.record;
      const byId=new Map(assetRecords.map(a=>[a.id,a]));
      for(const asset of draft.assets)byId.set(asset.id,asset);
      assetRecords=[...byId.values()];
      recovered=true;
      if(!primaryError&&adapter.recoverSession){
        try{
          const published=await runWriterPersistenceMutation(documentFingerprint,async()=>{
            if(stale())return false;
            return adapter.recoverSession!(draft.baseline,draft.record,draft.assets);
          });
          if(published){await recovery.clearIfCurrent(draft).catch(()=>undefined);recovered=false;}
          else if(!stale()){
            // Another tab changed the primary between read and publication.
            // Keep both versions and display the current primary, not a stale claim.
            try{
              [documentRecord,assetRecords]=await Promise.all([adapter.loadDocument(documentFingerprint),adapter.listAssets(documentFingerprint)]);
            }catch{
              documentRecord=primaryRecord;assetRecords=primaryAssets;
            }
            recovered=false;
            useToastStore.getState().addToast({type:'info',title:'Writer recovery retained',message:'Primary content changed during recovery. Both versions remain available.',duration:10000});
          }
        }catch(cause){warn('writer','Writer primary recovery remains pending',{documentFingerprint,reason:String(cause)});}
      }
      if(recovered&&!stale())useToastStore.getState().addToast({type:'info',title:'Writer recovery loaded',message:'The local document and image assets are available. Primary storage has not been reconciled.',duration:10000});
    }else if(!stale()){
      useToastStore.getState().addToast({type:'info',title:'Writer recovery retained',message:'Primary Writer content differs from a local recovery snapshot. Both are retained; the current primary document is displayed.',duration:10000});
    }
  }
  if(primaryError&&!recovered)throw primaryError;
  if(options.onlyIfFound&&!documentRecord)return skipped();
  const elements = documentRecord?.elements ?? [];
  if (stale()) return skipped();
  if ((documentRecord && documentRecord.documentFingerprint !== documentFingerprint)
    || elements.some((element) => element.documentFingerprint !== documentFingerprint)
    || assetRecords.some((asset) => asset.documentFingerprint !== documentFingerprint)) {
    throw new Error('Writer persistence contains foreign document content.');
  }

  useWriterV2Store.getState().hydrateWriterSession({
    documentFingerprint,
    elements,
    assetRecords,
    persistedAt: documentRecord?.updatedAt ?? null,
    documentMeta: owner.writer.documentMeta?.mode === 'blankDocument' ? owner.writer.documentMeta : null,
  });
  const hydratedElements = useWriterV2Store.getState().elements;

  if (documentRecord && !recovered && !writerElementsEquivalent(elements, hydratedElements)) {
    const hydratedOwner = captureWriterPersistenceOwner();
    await runWriterPersistenceMutation(documentFingerprint, async () => {
      if (!isWriterPersistenceOwnerCurrent(hydratedOwner) || isCancelled()) return;
      await adapter.saveDocument(createWriterDocumentRecord(documentFingerprint, hydratedElements, documentRecord.updatedAt));
    });
  }

  return {
    documentFingerprint,
    elements: hydratedElements,
    assetRecords,
    loaded: !!documentRecord,
    updatedAt: documentRecord?.updatedAt ?? null,
    ...(recovered?{recovered:true}:{}),
  };
}

export async function saveWriterSessionToPersistence(
  documentFingerprint: string,
  adapter: WriterPersistenceAdapterV2,
  state: Pick<WriterV2StoreState, 'elements' | 'assetRecords'> = useWriterV2Store.getState(),
  savedAt = new Date().toISOString(),
  recovery:WriterRecoveryStorage=writerRecoveryStorage,
): Promise<WriterPersistenceSaveResult> {
  const owner = captureWriterPersistenceOwner();
  const writerState = owner.writer;
  if (!ownsWriterSnapshot(owner, documentFingerprint, state)) {
    throw new Error('Writer save rejected: snapshot does not belong to the active document.');
  }
  const session = useSessionStore.getState();
  const elements = (
    writerState.documentMeta?.mode === 'pdfOverlay'
      ? normalizeWriterPageAnchors(state.elements, session.pageGraph)
      : cloneElements(state.elements)
  ).map((element) => ({
    ...element,
    documentFingerprint,
  }));
  const assetRecords = state.assetRecords.map((asset) => ({
    ...asset,
    documentFingerprint,
    updatedAt: savedAt,
  }));

  const record = createWriterDocumentRecord(documentFingerprint, elements, savedAt);
  let storage:'primary'|'recovery'='primary';
  await runWriterPersistenceMutation(documentFingerprint, async () => {
    if (!isWriterPersistenceOwnerCurrent(owner)) {
      throw new Error('Writer save rejected: snapshot changed before persistence began.');
    }
    let baseline:WriterDocumentRecordV2|null=null;
    let baselineKnown=false;
    try{baseline=await adapter.loadDocument(documentFingerprint);baselineKnown=true;}catch{/* primary may be unavailable */}
    const old=await recovery.read(documentFingerprint).catch(()=>null);
    if(!isWriterPersistenceOwnerCurrent(owner))throw new Error('Writer save rejected: snapshot changed before persistence began.');
    const snapshot:WriterRecoverySnapshot={version:1,documentFingerprint,baselineKnown,baseline,record,assets:assetRecords};
    try{
      if(adapter.saveSession)await adapter.saveSession(record,assetRecords);
      else{
        for(const asset of assetRecords)await adapter.saveAsset(asset);
        await adapter.saveDocument(record);
      }
    }catch(cause){
      try{
        await recovery.retain(snapshot);
        storage='recovery';
        if(isWriterPersistenceOwnerCurrent(owner))useToastStore.getState().addToast({
          type:'info',title:'Writer edits retained locally',
          message:'Primary storage failed. Editable content and image assets were retained in independent local recovery.',
          duration:10000,
        });
        warn('writer','Writer primary save failed; recovery retained',{documentFingerprint,reason:String(cause)});
      }catch(recoveryCause){
        throw new Error('Writer persistence failed; edits remain open. Primary: '+String(cause)+'; recovery: '+String(recoveryCause));
      }
    }
    if(storage==='primary'&&old&&JSON.stringify(old.record)===JSON.stringify(record)){
      await recovery.clearIfCurrent(old).catch(()=>undefined);
    }
    if (storage==='primary'&&isWriterPersistenceOwnerCurrent(owner)) {
      useWriterV2Store.getState().markWriterPersisted(savedAt);
    }
  });

  return {
    documentFingerprint,
    elementCount: elements.length,
    assetCount: assetRecords.length,
    savedAt,
    storage,
  };
}

export function createWriterPersistenceController(
  documentFingerprint: string,
  adapter: WriterPersistenceAdapterV2,
): {
  load: () => Promise<WriterPersistenceLoadResult>;
  save: () => Promise<WriterPersistenceSaveResult>;
  flush: () => Promise<WriterPersistenceSaveResult>;
} {
  return {
    load: () => loadWriterSessionFromPersistence(documentFingerprint, adapter),
    save: () => saveWriterSessionToPersistence(documentFingerprint, adapter),
    flush: () => saveWriterSessionToPersistence(documentFingerprint, adapter),
  };
}

function cloneElements(elements: WriterElementV2[]): WriterElementV2[] {
  return elements.map((element) => ({
    ...element,
    assetIds: element.assetIds ? [...element.assetIds] : undefined,
    rect: { ...element.rect },
    style: { ...element.style },
    tableData: element.tableData
      ? {
          ...element.tableData,
          columns: element.tableData.columns.map((column) => ({ ...column })),
          rows: element.tableData.rows.map((row) => ({
            ...row,
            cells: row.cells.map((cell) => ({ ...cell })),
          })),
        }
      : undefined,
    callout: element.callout
      ? {
          ...element.callout,
          anchorPoint: element.callout.anchorPoint
            ? { ...element.callout.anchorPoint }
            : undefined,
        }
      : undefined,
  }));
}


function writerElementsEquivalent(
  left: WriterElementV2[],
  right: WriterElementV2[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((element, index) => {
    const other = right[index];
    return Boolean(
      other
      && element.id === other.id
      && element.pageIndex === other.pageIndex
      && element.pageId === other.pageId
    );
  });
}
