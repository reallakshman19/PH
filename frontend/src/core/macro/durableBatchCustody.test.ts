import { beforeEach, describe, expect, it } from 'vitest';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import type { BatchOutputArtifact, BatchRunResult } from './batchRunner';
import {
  configureBatchCustodyAdapter,
  useMacroOutputQueueStore,
} from './outputQueueStore';
import {
  createVolatileBatchCustodyAdapter,
  type BatchCustodyAdapter,
} from './durableBatchCustody';

const name = 'one-source.pdf';
const sourceSha256 = 'sha256:' + 'a'.repeat(64);
const recipeSha256 = 'sha256:' + 'b'.repeat(64);

async function outputGroup(): Promise<BatchOutputArtifact[]> {
  const bytes = [
    new Uint8Array([37, 80, 68, 70, 45, 49]),
    new Uint8Array([37, 80, 68, 70, 45, 50]),
  ];
  return Promise.all(bytes.map(async (value, index) => ({
    outputIndex: index,
    outputPageCount: index === 0 ? 3 : 1,
    outputKind: index === 0 ? 'working-copy' as const : 'auxiliary' as const,
    originalOutputName: index ? 'one-page.pdf' : undefined,
    fileName: name,
    inputIndex: 0,
    inputPageCount: 3,
    sourceSha256,
    recipeId: 'batch-extract-current',
    recipeSha256,
    batchRunId: 'custody-run-1',
    outputName: `001-source-${index}.pdf`,
    outputSha256: await FileAdapter.hashBytes(value),
    bytes: value,
  })));
}

function reportFixture(): BatchRunResult {
  return {
    outcome: 'completed',
    cancelled: false,
    records: [],
    summary: {
      selected: 1, processed: 1, succeeded: 1,
      outputsPrepared: 2, outputsHandedOff: 2,
      failed: 0, cancelled: 0, notRun: 0,
    },
    metadata: {
      runId: 'custody-run-1',
      recipeId: 'batch-extract-current',
      recipeSha256,
      startedAt: '2026-11-19T00:00:00.000Z',
      endedAt: '2026-11-19T00:00:01.000Z',
    },
    evidence: {} as BatchRunResult['evidence'],
  };
}

describe('WP07 R4 durable batch output custody contract', () => {
  let adapter: BatchCustodyAdapter;

  beforeEach(() => {
    adapter = createVolatileBatchCustodyAdapter();
    configureBatchCustodyAdapter(adapter);
  });

  it('retains ordinary workflow outputs across rehydration and retires only acknowledged copies',async()=>{
    const rows=new Map<string,import('./outputQueueStore').MacroOutputQueueItem>();
    const persistent:BatchCustodyAdapter={...adapter,persistent:true,async loadWorkflowOutputs(){return [...rows.values()];},async stageWorkflowOutputs(items){for(const row of items)rows.set(row.id,row);},async deleteWorkflowOutputs(ids){for(const id of ids)rows.delete(id);}};
    configureBatchCustodyAdapter(persistent);
    const original=await outputGroup();const result=await useMacroOutputQueueStore.getState().enqueueDurableOutputs(original.map(item=>({name:item.outputName,bytes:item.bytes})),{sourceKind:'macro'});
    expect(result.warning).toBeUndefined();expect(rows.size).toBe(2);
    configureBatchCustodyAdapter(persistent);await useMacroOutputQueueStore.getState().hydrateWorkflowOutputs();
    expect(useMacroOutputQueueStore.getState().outputs.map(row=>row.id)).toEqual(result.ids);
    useMacroOutputQueueStore.getState().clearOutputs();expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(2);
    await useMacroOutputQueueStore.getState().acknowledgeWorkflowOutput(result.ids[0]);expect(rows.size).toBe(1);
  });
  it('reconciles ordinary outputs removed by another tab and preserves volatile work',async()=>{
    const rows=new Map<string,import('./outputQueueStore').MacroOutputQueueItem>();
    const persistent:BatchCustodyAdapter={...adapter,persistent:true,async loadWorkflowOutputs(){return [...rows.values()];},async stageWorkflowOutputs(items){for(const row of items)rows.set(row.id,row);},async deleteWorkflowOutputs(ids){for(const id of ids)rows.delete(id);}};
    configureBatchCustodyAdapter(persistent);
    const saved=await useMacroOutputQueueStore.getState().enqueueDurableOutputs([{name:'one.pdf',bytes:new Uint8Array([1,2,3])}]);
    useMacroOutputQueueStore.getState().enqueueOutputs([{name:'session.pdf',bytes:new Uint8Array([4])}]);
    rows.delete(saved.ids[0]);await useMacroOutputQueueStore.getState().refreshWorkflowCustody();
    expect(useMacroOutputQueueStore.getState().outputs.map(row=>row.name)).toEqual(['session.pdf']);
  });
  it('reserves names across concurrent durable publications in the same tab',async()=>{
    const store=useMacroOutputQueueStore.getState();
    await Promise.all([store.enqueueDurableOutputs([{name:'Report.pdf',bytes:new Uint8Array([1])}],{sourceKind:'generated'}),store.enqueueDurableOutputs([{name:'Report.pdf',bytes:new Uint8Array([2])}],{sourceKind:'generated'})]);
    expect(useMacroOutputQueueStore.getState().outputs.map(row=>row.name)).toEqual(['Report.pdf','Report-2.pdf']);
  });
  it('falls back to session custody when persistent output storage rejects a write',async()=>{
    configureBatchCustodyAdapter({...adapter,persistent:true,async stageWorkflowOutputs(){throw Error('Storage quota');}});
    const result=await useMacroOutputQueueStore.getState().enqueueDurableOutputs([{name:'recovered.pdf',bytes:new Uint8Array([1,2,3])}]);
    expect(result.warning).toContain('Storage quota');expect(useMacroOutputQueueStore.getState().outputs[0].workflowCustody).toBe('volatile');
  });

  it('restores all per-input PDFs and the report after a simulated browser-context restart', async () => {
    const files = await outputGroup();
    const ids = await useMacroOutputQueueStore.getState().enqueueBatchOutputs(files);
    await useMacroOutputQueueStore.getState().saveBatchReport(reportFixture());
    expect(ids).toHaveLength(2);
    expect(useMacroOutputQueueStore.getState().batchCustodyStatus).toBe('volatile');
    configureBatchCustodyAdapter({
      ...adapter,
      // Emulate IndexedDB UUID-primary-key ordering, not commit ordering.
      async loadOutputs() { return (await adapter.loadOutputs()).reverse(); },
    });
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(0);
    await useMacroOutputQueueStore.getState().hydrateBatchCustody();
    const restored = useMacroOutputQueueStore.getState();
    expect(restored.outputs.map((o) => o.id)).toEqual(ids);
    expect(restored.outputs.map((o) => o.sourceOutputIndex)).toEqual([0, 1]);
    expect(restored.outputs.map((o) => o.bytes)).toEqual(files.map((o) => o.bytes));
    expect(restored.lastBatchReport?.metadata.runId).toBe('custody-run-1');
  });

  it('awaits durable delete before hiding a receipt-confirmed output; the other is recoverable', async () => {
    const files = await outputGroup();
    const ids = await useMacroOutputQueueStore.getState().enqueueBatchOutputs(files);
    await useMacroOutputQueueStore.getState().acknowledgeBatchOutput(ids[0], 'native-readback-verified', 'one-source.pdf', files[0].outputSha256);
    expect(useMacroOutputQueueStore.getState().outputs.map((o) => o.id)).toEqual([ids[1]]);
    expect(useMacroOutputQueueStore.getState().batchReceipts).toMatchObject([{
      id: ids[0],
      method: 'native-readback-verified',
      readbackSha256: files[0].outputSha256,
    }]);
    configureBatchCustodyAdapter(adapter);
    await useMacroOutputQueueStore.getState().hydrateBatchCustody();
    expect(useMacroOutputQueueStore.getState().outputs.map((o) => o.id)).toEqual([ids[1]]);
    expect(useMacroOutputQueueStore.getState().batchReceipts).toHaveLength(1);
    expect(useMacroOutputQueueStore.getState().batchReceipts[0]).toMatchObject({
      id: ids[0], method: 'native-readback-verified',
    });
  });

  it('recovers healthy PDFs alongside changed persisted bytes and marks the damaged record', async () => {
    const files = await outputGroup();
    const ids = await useMacroOutputQueueStore.getState().enqueueBatchOutputs(files);
    const stored = await adapter.loadOutputs();
    // Simulate a damaged browser-origin record. Replace the adapter with an
    // adversarial read adapter; its original store remains independently intact.
    configureBatchCustodyAdapter({
      ...adapter,
      async loadOutputs() {
        return stored.map((row) => row.id === ids[1]
          ? { ...row, bytes: new Uint8Array([37, 80, 68, 70, 45, 88]) }
          : row);
      },
    });
    await useMacroOutputQueueStore.getState().hydrateBatchCustody();
    const recovered=useMacroOutputQueueStore.getState();
    expect(recovered.outputs).toHaveLength(2);
    expect(recovered.outputs.find(row=>row.id===ids[0])?.custodyWarning).toBeUndefined();
    expect(recovered.outputs.find(row=>row.id===ids[1])?.custodyWarning).toContain('RECOVERY_OUTPUT_HASH_MISMATCH');
    expect(recovered.batchCustodyError).toContain('RECOVERY_OUTPUT_HASH_MISMATCH');
    expect(recovered.batchCustodyStatus).toBe('volatile');
    expect(await adapter.loadOutputs()).toHaveLength(2);
    configureBatchCustodyAdapter(adapter);
    await useMacroOutputQueueStore.getState().hydrateBatchCustody();
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(2);
  });

  it('never publishes output bytes if storage rejects the whole group', async () => {
    configureBatchCustodyAdapter({
      ...adapter,
      async stageGroup() { throw new Error('QuotaExceededError: no capacity'); },
    });
    await expect(useMacroOutputQueueStore.getState().enqueueBatchOutputs(await outputGroup()))
      .rejects.toThrow(/QuotaExceededError/);
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(0);
    expect(useMacroOutputQueueStore.getState().batchCustodyStatus).toBe('blocked');
  });

  it('a failed durable receipt delete retains the PDF until a later successful retry', async () => {
    const files = await outputGroup();
    const ids = await useMacroOutputQueueStore.getState().enqueueBatchOutputs(files);
    configureBatchCustodyAdapter({
      ...adapter,
      async acknowledge() { throw new Error('IndexedDB delete denied'); },
    });
    await useMacroOutputQueueStore.getState().hydrateBatchCustody();
    await expect(useMacroOutputQueueStore.getState().acknowledgeBatchOutput(ids[0], 'browser-user-confirmed'))
      .rejects.toThrow(/delete denied/);
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(2);
    configureBatchCustodyAdapter(adapter);
    await useMacroOutputQueueStore.getState().hydrateBatchCustody();
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(2);
    await useMacroOutputQueueStore.getState().acknowledgeBatchOutput(ids[0], 'browser-user-confirmed');
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(1);
    expect(useMacroOutputQueueStore.getState().batchReceipts[0].method).toBe('browser-user-confirmed');
  });

  it('legacy memory-only set/clear cannot silently discard durable batch PDFs', async () => {
    await useMacroOutputQueueStore.getState().enqueueBatchOutputs(await outputGroup());
    useMacroOutputQueueStore.getState().setOutputs([]);
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(2);
    useMacroOutputQueueStore.getState().clearOutputs();
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(2);
    await useMacroOutputQueueStore.getState().clearAllOutputs();
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(0);
    expect(await adapter.loadOutputs()).toHaveLength(0);
    const receipts = await adapter.loadReceipts();
    expect(receipts).toHaveLength(2);
    expect(receipts.every((receipt) => receipt.method === 'discarded-without-receipt')).toBe(true);
  });

  it('rejects a fabricated native receipt without a matching saved-byte digest', async () => {
    const [id] = await useMacroOutputQueueStore.getState().enqueueBatchOutputs(await outputGroup());
    await expect(useMacroOutputQueueStore.getState().acknowledgeBatchOutput(
      id, 'native-readback-verified', 'one-source.pdf', 'sha256:' + 'f'.repeat(64),
    )).rejects.toThrow(/BATCH_RECEIPT_IDENTITY_INVALID/);
    expect((await adapter.loadOutputs()).length).toBe(2);
    expect(await adapter.loadReceipts()).toEqual([]);
  });

  it('records explicit user-confirmed browser receipt separately from native readback', async () => {
    const ids = await useMacroOutputQueueStore.getState().enqueueBatchOutputs(await outputGroup());
    await useMacroOutputQueueStore.getState().acknowledgeBatchOutput(ids[0], 'browser-user-confirmed');
    configureBatchCustodyAdapter(adapter);
    await useMacroOutputQueueStore.getState().hydrateBatchCustody();
    expect(useMacroOutputQueueStore.getState().batchReceipts).toMatchObject([
      { id: ids[0], method: 'browser-user-confirmed' },
    ]);
    expect(useMacroOutputQueueStore.getState().batchReceipts[0].readbackSha256).toBeUndefined();
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(1);
  });
});
