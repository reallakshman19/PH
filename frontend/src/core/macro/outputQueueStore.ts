import { create } from 'zustand';
import { v4 as uuidv4 } from 'uuid';
import type { MacroOutputFile } from './types';
import type { BatchRunResult, BatchOutputArtifact } from './batchRunner';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { reserveGeneratedDocumentOutputName } from './generateDocument/generateDocumentOutputName';
import {
  createBestAvailableBatchCustodyAdapter,
  type BatchCustodyAdapter,
  type BatchOutputReceipt,
  type BatchReceiptMethod,
} from './durableBatchCustody';

/** Ordinary workflow outputs share the custody database; batch receipts remain independent. */
export interface MacroOutputQueueItem extends MacroOutputFile {
  id: string;
  sourceKind?: 'macro' | 'generated' | 'batch';
  sourceDocumentKey?: string;
  sourceRecipeId?: string;
  sourceRecipeSha256?: string;
  sourceFileName?: string;
  sourceInputIndex?: number;
  sourceOutputIndex?: number;
  sourceOutputKind?: 'working-copy' | 'auxiliary';
  sourceOutputOriginalName?: string;
  sourceSha256?: string;
  outputSha256?: string;
  batchRunId?: string;
  /** UI FIFO ordering, not source-document identity. */
  custodyStagedAt?: number;
  workflowCustody?:'persistent'|'volatile';
  custodyWarning?:string;
}

export type BatchCustodyStatus = 'uninitialized' | 'loading' | 'persistent'
  | 'volatile' | 'blocked';

type OutputChange =
  | MacroOutputQueueItem[]
  | ((current: MacroOutputQueueItem[]) => MacroOutputQueueItem[]);

export interface MacroOutputQueueState {
  outputs: MacroOutputQueueItem[];
  /** Immutable receipt/discard tombstones survive output-byte retirement and reload. */
  batchReceipts: BatchOutputReceipt[];
  lastBatchReport: BatchRunResult | null;
  batchCustodyStatus: BatchCustodyStatus;
  batchCustodyError: string | null;
  /** Load persisted bytes only after independently checking their SHA-256. */
  hydrateBatchCustody: () => Promise<void>;
  /** Database transaction must finish before any output becomes visible. */
  enqueueBatchOutputs: (files: readonly BatchOutputArtifact[]) => Promise<string[]>;
  /** Delete persisted bytes first; only then acknowledge and hide in the UI. */
  acknowledgeBatchOutput: (
    id: string,
    method: Exclude<BatchReceiptMethod, 'discarded-without-receipt'>,
    externalFileName?: string,
    readbackSha256?: string,
  ) => Promise<void>;
  clearAllOutputs: () => Promise<void>;
  saveBatchReport: (report: BatchRunResult) => Promise<void>;
  /** Legacy in-session setter; product batches use saveBatchReport. */
  setLastBatchReport: (report: BatchRunResult | null) => void;
  /** Legacy API cannot silently discard durable batch rows. */
  setOutputs: (change: OutputChange) => void;
  hydrateWorkflowOutputs:()=>Promise<void>;
  refreshWorkflowCustody:()=>Promise<void>;
  enqueueDurableOutputs:(files:readonly MacroOutputFile[],provenance?:OutputProvenance)=>Promise<{ids:string[];warning?:string}>;
  acknowledgeWorkflowOutput:(id:string)=>Promise<void>;
  enqueueOutputs: (
    files: readonly MacroOutputFile[],
    provenance?: Pick<MacroOutputQueueItem,
      | 'sourceKind'
      | 'sourceDocumentKey'
      | 'sourceRecipeId'
      | 'sourceRecipeSha256'
      | 'sourceFileName'
      | 'sourceInputIndex'
      | 'sourceSha256'
      | 'outputSha256'
      | 'batchRunId'
    >,
  ) => string[];
  /** Memory-only clearing is intentionally unable to remove durable batch rows. */
  clearOutputs: () => void;
}

type OutputProvenance=NonNullable<Parameters<MacroOutputQueueState['enqueueOutputs']>[1]>;
let workflowHydration:Promise<void>|null=null;
let workflowMutation:Promise<unknown>=Promise.resolve();
function serializeWorkflowCustody<T>(work:()=>Promise<T>):Promise<T>{const task=workflowMutation.then(work);workflowMutation=task.catch(()=>undefined);return task;}
const CUSTODY_CHANNEL='pdfhub-workflow-custody-v1';
function announceCustodyChange(){if(typeof window==='undefined'||typeof BroadcastChannel==='undefined')return;try{const channel=new BroadcastChannel(CUSTODY_CHANNEL);channel.postMessage('changed');channel.close();}catch{/* focus refresh remains available */}}
/** Notifications carry no document bytes. Reconcile persisted state on demand. */
export function subscribeWorkflowCustodyChanges(onError:(error:unknown)=>void=()=>undefined):()=>void{
  if(typeof window==='undefined')return()=>undefined;
  let channel:BroadcastChannel|undefined;
  let active=true;
  const refresh=()=>{if(!active)return;void useMacroOutputQueueStore.getState().refreshWorkflowCustody().catch(onError);};
  try{if(typeof BroadcastChannel!=='undefined'){channel=new BroadcastChannel(CUSTODY_CHANNEL);channel.onmessage=refresh;}}catch{/* focus refresh remains available */}
  window.addEventListener('focus',refresh);
  return()=>{active=false;channel?.close();window.removeEventListener('focus',refresh);};
}
let batchCustody: BatchCustodyAdapter = createBestAvailableBatchCustodyAdapter();
let hydration: Promise<void> | null = null;

function validateRecoveredBatch(row: MacroOutputQueueItem): void {
  if (
    row.sourceKind !== 'batch'
    || !row.id
    || !row.name
    || !row.batchRunId
    || !Number.isSafeInteger(row.sourceInputIndex)
    || (row.sourceInputIndex ?? -1) < 0
    || !Number.isSafeInteger(row.sourceOutputIndex)
    || (row.sourceOutputIndex ?? -1) < 0
    || !/^sha256:[a-f0-9]{64}$/.test(row.outputSha256 ?? '')
    || !/^sha256:[a-f0-9]{64}$/.test(row.sourceSha256 ?? '')
    || !/^sha256:[a-f0-9]{64}$/.test(row.sourceRecipeSha256 ?? '')
    || !(row.bytes instanceof Uint8Array)
  ) {
    throw new Error('RECOVERY_IDENTITY_INVALID: batch output has invalid custody metadata.');
  }
}

function receiptFor(
  row: MacroOutputQueueItem,
  method: BatchReceiptMethod,
  externalFileName?: string,
  readbackSha256?: string,
): BatchOutputReceipt {
  if (row.sourceKind !== 'batch' || !row.outputSha256 || !row.sourceSha256
    || !row.batchRunId || row.sourceInputIndex === undefined || row.sourceOutputIndex === undefined) {
    throw new Error('BATCH_RECEIPT_SOURCE_IDENTITY_MISSING');
  }
  return {
    id: row.id,
    batchRunId: row.batchRunId,
    sourceInputIndex: row.sourceInputIndex,
    sourceOutputIndex: row.sourceOutputIndex,
    sourceSha256: row.sourceSha256,
    outputSha256: row.outputSha256,
    outputName: row.name,
    method,
    recordedAt: new Date().toISOString(),
    ...(externalFileName ? { externalFileName } : {}),
    ...(readbackSha256 ? { readbackSha256 } : {}),
  };
}

function failCustody(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  useMacroOutputQueueStore.setState({
    batchCustodyStatus: 'blocked',
    batchCustodyError: message,
  });
  hydration = null;
  throw error;
}

async function hydrateCustody(): Promise<void> {
  const status = useMacroOutputQueueStore.getState().batchCustodyStatus;
  if (status === 'persistent' || status === 'volatile') return;
  if (status === 'blocked') {
    throw new Error(useMacroOutputQueueStore.getState().batchCustodyError ?? 'Output custody is blocked.');
  }
  if (!hydration) {
    hydration = (async () => {
      useMacroOutputQueueStore.setState({ batchCustodyStatus: 'loading', batchCustodyError: null });
      const adapter=batchCustody;
      const [stored, report, receipts] = adapter.loadCustodySnapshot
        ? await adapter.loadCustodySnapshot().then(snapshot=>[snapshot.outputs,snapshot.report,snapshot.receipts] as const)
        : await Promise.all([adapter.loadOutputs(), adapter.loadLatestReport(), adapter.loadReceipts()]);
      if(adapter!==batchCustody)return;
      const recoveryWarnings:string[]=[];
      // IndexedDB getAll follows UUID primary keys, NOT execution order.
      // Restore stable batch-group FIFO with the saved staging time and
      // exact per-input/per-output ordinals; never infer order from filenames.
      stored.sort((left, right) =>
        (left.custodyStagedAt ?? 0) - (right.custodyStagedAt ?? 0)
        || (left.batchRunId ?? '').localeCompare(right.batchRunId ?? '')
        || (left.sourceInputIndex ?? 0) - (right.sourceInputIndex ?? 0)
        || (left.sourceOutputIndex ?? 0) - (right.sourceOutputIndex ?? 0),
      );
      const occurrences = new Set<string>();
      const recoverable:MacroOutputQueueItem[]=[];
      for (const row of stored) {
        try{
          validateRecoveredBatch(row);
          const occurrence = `${row.batchRunId}:${row.sourceInputIndex}:${row.sourceOutputIndex}`;
          if(occurrences.has(occurrence))throw Error('RECOVERY_OCCURRENCE_DUPLICATED: two outputs have one custody identity.');
          occurrences.add(occurrence);
          if(await FileAdapter.hashBytes(row.bytes)!==row.outputSha256)throw Error('RECOVERY_OUTPUT_HASH_MISMATCH: '+row.name);
          recoverable.push(row);
        }catch(error){
          const warning=String(error)+' — original retained; save a separate recovery copy if needed.';
          recoveryWarnings.push(warning);
          if(row.id&&row.bytes instanceof Uint8Array)recoverable.push({...row,name:row.name||'Recovery-'+row.id+'.pdf',custodyWarning:warning});
        }
      }
      const savedReceiptIds = new Set<string>();
      const validReceipts:BatchOutputReceipt[]=[];
      for (const receipt of receipts) {
        if (!receipt.id || !receipt.batchRunId || !/^sha256:[a-f0-9]{64}$/.test(receipt.outputSha256)
          || !/^sha256:[a-f0-9]{64}$/.test(receipt.sourceSha256)
          || !Number.isSafeInteger(receipt.sourceInputIndex)
          || !Number.isSafeInteger(receipt.sourceOutputIndex)
          || !Number.isFinite(Date.parse(receipt.recordedAt))
          || !['native-readback-verified', 'browser-user-confirmed', 'discarded-without-receipt'].includes(receipt.method)
          || savedReceiptIds.has(receipt.id)
          || stored.some((row) => row.id === receipt.id)) {
          recoveryWarnings.push('RECOVERY_RECEIPT_IDENTITY_INVALID: receipt ledger conflicts with queued PDFs; original entries retained.');
          continue;
        }
        savedReceiptIds.add(receipt.id);
        validReceipts.push(receipt);
      }
      validReceipts.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
      if(adapter!==batchCustody)return;
      useMacroOutputQueueStore.setState((state) => {
        const currentIds = new Set(state.outputs.map((item) => item.id));
        return {
          outputs: [
            ...recoverable.filter((item) => !currentIds.has(item.id)),
            ...state.outputs.filter(item=>!savedReceiptIds.has(item.id)).map(item=>{
              const storedRow=recoverable.find(row=>row.id===item.id);
              return storedRow?.custodyWarning?{...item,custodyWarning:storedRow.custodyWarning}:item;
            }),
          ],
          lastBatchReport: state.lastBatchReport ?? report,
          batchReceipts: validReceipts,
          batchCustodyStatus: batchCustody.persistent ? 'persistent' : 'volatile',
          batchCustodyError: recoveryWarnings.length?recoveryWarnings.join('\n'):null,
        };
      });
    })().catch(failCustody);
  }
  await hydration;
}

/** Allows isolated tests to use a fresh adapter without touching browser IDB. */
export function configureBatchCustodyAdapter(adapter: BatchCustodyAdapter): void {
  batchCustody = adapter;
  hydration = null;
  workflowHydration=null;
  useMacroOutputQueueStore.setState({
    outputs: [],
    batchReceipts: [],
    lastBatchReport: null,
    batchCustodyStatus: 'uninitialized',
    batchCustodyError: null,
  });
}

export const useMacroOutputQueueStore = create<MacroOutputQueueState>((set, get) => ({
  outputs: [],
  batchReceipts: [],
  lastBatchReport: null,
  batchCustodyStatus: 'uninitialized',
  batchCustodyError: null,
  hydrateBatchCustody: hydrateCustody,
  refreshWorkflowCustody:async()=>{
    if(workflowHydration)await workflowHydration.catch(()=>undefined);
    workflowHydration=null;
    await get().hydrateWorkflowOutputs();
    if(batchCustody.persistent){
      if(hydration)await hydration.catch(()=>undefined);
      hydration=null;set({batchCustodyStatus:'uninitialized'});await hydrateCustody();
    }
  },
  hydrateWorkflowOutputs:()=>{
    if(!workflowHydration){
      const adapter=batchCustody;
      workflowHydration=serializeWorkflowCustody(async()=>{
        if(!adapter.loadWorkflowOutputs)return;
        const rows=await adapter.loadWorkflowOutputs();
        const recovered:MacroOutputQueueItem[]=[];
        for(const row of rows){
          if(!row.id||!row.name||row.sourceKind==='batch'||!(row.bytes instanceof Uint8Array))continue;
          // Keep damaged bytes available for explicit recovery rather than silently dropping them.
          let warning:string|undefined;
          try{if(!row.outputSha256||await FileAdapter.hashBytes(row.bytes)!==row.outputSha256)warning='Stored PDF digest differs; inspect before use.';}catch(error){warning='Stored PDF could not be checked: '+String(error);}
          recovered.push({...row,workflowCustody:'persistent',custodyWarning:warning});
        }
        if(adapter!==batchCustody)return;
        const byId=new Map(recovered.map(row=>[row.id,row]));
        set(state=>({outputs:[...state.outputs.flatMap(row=>row.workflowCustody==='persistent'&&row.sourceKind!=='batch'?(byId.has(row.id)?[byId.get(row.id)!]:[]):[row]),...recovered.filter(row=>!state.outputs.some(item=>item.id===row.id))]}));
      }).catch(error=>{workflowHydration=null;throw error;});
    }
    return workflowHydration;
  },
  enqueueDurableOutputs:(files,provenance={})=>serializeWorkflowCustody(async()=>{
    const adapter=batchCustody;
    const usedNames=provenance.sourceKind==='generated'?new Set(get().outputs.map(item=>item.name.toLowerCase())):null;
    const rows:MacroOutputQueueItem[]=files.map(file=>({id:uuidv4(),name:usedNames?reserveGeneratedDocumentOutputName(file.name,usedNames):file.name,bytes:new Uint8Array(file.bytes),...provenance,workflowCustody:'volatile',custodyStagedAt:Date.now()}));
    if(!rows.length)return {ids:[]};
    let warning:string|undefined;
    try{
      if(!adapter.persistent||!adapter.stageWorkflowOutputs)throw Error('Persistent output storage unavailable.');
      for(const row of rows){row.outputSha256=await FileAdapter.hashBytes(row.bytes);row.workflowCustody='persistent';}
      await adapter.stageWorkflowOutputs(rows);
    }catch(error){warning='Outputs retained for this session only; save before reload. '+String(error);for(const row of rows){row.workflowCustody='volatile';row.custodyWarning=warning;}}
    set(state=>({outputs:[...state.outputs,...rows]}));
    if(!warning)announceCustodyChange();
    return {ids:rows.map(row=>row.id),warning};
  }),
  acknowledgeWorkflowOutput:(id)=>serializeWorkflowCustody(async()=>{
    const row=get().outputs.find(item=>item.id===id);
    if(!row||row.sourceKind==='batch')return;
    if(row.workflowCustody==='persistent'){
      if(!batchCustody.deleteWorkflowOutputs)throw Error('Output storage is unavailable; retained in queue.');
      await batchCustody.deleteWorkflowOutputs([id]);
    }
    set(state=>({outputs:state.outputs.filter(item=>item.id!==id)}));
    announceCustodyChange();
  }),
  setLastBatchReport: (report) => set({ lastBatchReport: report }),
  saveBatchReport: async (report) => {
    set({lastBatchReport:report});
    try{await batchCustody.saveLatestReport(report);announceCustodyChange();}
    catch(error){set({batchCustodyError:'Report retained in this session; browser storage unavailable. '+String(error)});}
  },
  setOutputs: (change) => set((state) => {
    const requested = typeof change === 'function' ? change(state.outputs) : change;
    const requestedIds = new Set(requested.map((item) => item.id));
    const retained = state.outputs.filter((item) =>
      (item.sourceKind === 'batch'||item.workflowCustody==='persistent') && !requestedIds.has(item.id),
    );
    return { outputs: [...requested, ...retained] };
  }),
  clearOutputs: () => set((state) => ({
    outputs: state.outputs.filter((row) => row.sourceKind === 'batch'||row.workflowCustody==='persistent'),
  })),
  clearAllOutputs: async () => {
    await get().hydrateWorkflowOutputs();
    await serializeWorkflowCustody(async()=>{
    const ordinary=get().outputs.filter(row=>row.sourceKind!=='batch');
    const persistent=ordinary.filter(row=>row.workflowCustody==='persistent').map(row=>row.id);
    if(persistent.length){if(!batchCustody.deleteWorkflowOutputs)throw Error('Output storage unavailable.');await batchCustody.deleteWorkflowOutputs(persistent);}
    const ordinaryIds=new Set(ordinary.map(row=>row.id));
    set(state=>({outputs:state.outputs.filter(row=>!ordinaryIds.has(row.id))}));
    announceCustodyChange();
    });
    await hydrateCustody();
    const batchRows = get().outputs.filter((row) => row.sourceKind === 'batch');
    const discarded:BatchOutputReceipt[]=[];
    for(const row of batchRows){
      try{discarded.push(receiptFor(row,'discarded-without-receipt'));}
      catch(error){set({batchCustodyError:'An output with invalid receipt identity was retained: '+String(error)});}
    }
    try {
      // Journal every intentional destruction in the same transaction that
      // removes the last recoverable browser-local copy.
      await batchCustody.discardOutputs(discarded);
      const ids = new Set(discarded.map((receipt) => receipt.id));
      set((state) => ({
        outputs: state.outputs.filter((item) => !ids.has(item.id)),
        batchReceipts: [...state.batchReceipts, ...discarded],
      }));
      announceCustodyChange();
    } catch (error) {
      failCustody(error);
    }
  },
  acknowledgeBatchOutput: async (id, method, externalFileName, readbackSha256) => {
    await hydrateCustody();
    const row = get().outputs.find((item) => item.id === id);
    if (!row || row.sourceKind !== 'batch') return;
    const receipt = receiptFor(row, method, externalFileName, readbackSha256);
    try {
      // One transaction: write immutable evidence AND retire output bytes.
      await batchCustody.acknowledge(id, receipt);
      set((state) => ({
        outputs: state.outputs.filter((item) => item.id !== id),
        batchReceipts: [...state.batchReceipts, receipt],
      }));
      announceCustodyChange();
    } catch (error) {
      failCustody(error);
    }
  },
  enqueueBatchOutputs: async (files) => {
    if (!files.length) throw new Error('Batch output group has no PDFs.');
    await hydrateCustody();
    const first = files[0];
    const names = new Set<string>();
    const snapshots = files.map((item, index) => {
      if (
        item.outputIndex !== index
        || item.outputKind !== (index === 0 ? 'working-copy' : 'auxiliary')
        || item.batchRunId !== first.batchRunId
        || item.inputIndex !== first.inputIndex
        || item.sourceSha256 !== first.sourceSha256
        || item.recipeId !== first.recipeId
        || item.recipeSha256 !== first.recipeSha256
        || item.fileName !== first.fileName
        || !/^sha256:[a-f0-9]{64}$/.test(item.outputSha256)
        || !/^sha256:[a-f0-9]{64}$/.test(item.sourceSha256)
        || !/^sha256:[a-f0-9]{64}$/.test(item.recipeSha256)
        || !item.batchRunId.trim()
        || !item.outputName.trim()
        || names.has(item.outputName)
        || !(item.bytes instanceof Uint8Array)
      ) {
        throw new Error('Batch output group has inconsistent provenance or repeated identity.');
      }
      names.add(item.outputName);
      return { ...item, bytes: new Uint8Array(item.bytes) };
    });
    for (const item of snapshots) {
      if (await FileAdapter.hashBytes(item.bytes) !== item.outputSha256) {
        throw new Error(`Batch output SHA-256 mismatch for output #${item.outputIndex}.`);
      }
    }
    const custodyStagedAt = Date.now();
    const queued: MacroOutputQueueItem[] = snapshots.map((item) => ({
      id: uuidv4(),
      name: item.outputName,
      bytes: item.bytes,
      sourceKind: 'batch' as const,
      sourceFileName: item.fileName,
      sourceInputIndex: item.inputIndex,
      sourceOutputIndex: item.outputIndex,
      sourceOutputKind: item.outputKind,
      sourceOutputOriginalName: item.originalOutputName,
      sourceSha256: item.sourceSha256,
      outputSha256: item.outputSha256,
      sourceRecipeId: item.recipeId,
      sourceRecipeSha256: item.recipeSha256,
      batchRunId: item.batchRunId,
      custodyStagedAt,
    }));
    if (get().outputs.some((item) =>
      item.sourceKind === 'batch'
      && item.batchRunId === first.batchRunId
      && item.sourceInputIndex === first.inputIndex,
    ) || get().batchReceipts.some((receipt) =>
      receipt.batchRunId === first.batchRunId && receipt.sourceInputIndex === first.inputIndex,
    )) {
      throw new Error('Batch output group is already staged in the queue.');
    }
    // IndexedDB transaction completes BEFORE publishing any output in memory.
    try {
      await batchCustody.stageGroup(queued);
    } catch (error) {
      failCustody(error);
    }
    set((state) => ({ outputs: [...state.outputs, ...queued] }));
    announceCustodyChange();
    return queued.map((item) => item.id);
  },
  enqueueOutputs: (files, provenance = {}) => {
    const usedNames = provenance.sourceKind === 'generated'
      ? new Set(get().outputs.map((item) => item.name.toLowerCase()))
      : null;
    const queued = files.map((file) => ({
      id: uuidv4(),
      name: usedNames ? reserveGeneratedDocumentOutputName(file.name, usedNames) : file.name,
      bytes: new Uint8Array(file.bytes),
      ...provenance,
    }));
    if (queued.length > 0) {
      set((state) => ({ outputs: [...state.outputs, ...queued] }));
    }
    return queued.map((file) => file.id);
  },
}));
