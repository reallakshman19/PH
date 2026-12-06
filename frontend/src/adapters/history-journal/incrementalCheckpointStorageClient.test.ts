import {describe,it,expect} from 'vitest';
import {createInitialHistoryJournalManifest,forkHistoryJournalManifest,type HistoryJournalManifest} from '@/core/document-history/journal/types';
import {encodeHistoryManifestAsync,decodeHistoryManifestAsync} from './incrementalCheckpointStorageClient';
import {splitHistoryManifest} from './incrementalCheckpointStorage';

function fixture():HistoryJournalManifest{
  const manifest=createInitialHistoryJournalManifest({journalId:'codec-test',revisionStoreId:'revs',revisionId:'sha256:one',fileName:'test.pdf'});
  manifest.checkpoints.push({checkpointId:'periodic',kind:'PERIODIC',revision:manifest.checkpoints[0].revision,createdAt:manifest.createdAt,
    statePayload:{schemaVersion:1,annotations:[],writer:{elements:[],selectedIds:[],activeId:null}}});
  return manifest;
}
describe('immutable retained checkpoint codec',()=>{
  it('shares only recursively frozen validated snapshots and preserves mutable metadata isolation',async()=>{
    const source=fixture(),first=forkHistoryJournalManifest(source),second=forkHistoryJournalManifest(first);
    expect(first.checkpoints[1].statePayload).not.toBe(source.checkpoints[1].statePayload);
    expect(second.checkpoints[1].statePayload).toBe(first.checkpoints[1].statePayload);
    expect(Object.isFrozen(second.checkpoints[1].statePayload!.writer.elements)).toBe(true);
    second.checkpoints[1].revision.revisionId='sha256:two';
    expect(first.checkpoints[1].revision.revisionId).toBe('sha256:one');
    expect(await encodeHistoryManifestAsync(first)).toEqual(splitHistoryManifest(first));
    expect(await encodeHistoryManifestAsync(second)).toEqual(splitHistoryManifest(second));
  });
  it('reuses exact retained content but never trusts a changed or missing payload by id',async()=>{
    const source=fixture(),split=await encodeHistoryManifestAsync(source);
    const first=await decodeHistoryManifestAsync(split.header,split.payloads);
    const next=await decodeHistoryManifestAsync(split.header,split.payloads);
    expect(next.checkpoints[1].statePayload).toBe(first.checkpoints[1].statePayload);
    const changed=JSON.parse(split.payloads[0].payloadJson!);
    changed.writer.selectedIds=['changed'];
    const updated=await decodeHistoryManifestAsync(split.header,[{...split.payloads[0],payloadJson:JSON.stringify(changed)}]);
    expect(updated.checkpoints[1].statePayload?.writer.selectedIds).toEqual(['changed']);
    expect(updated.checkpoints[1].statePayload).not.toBe(first.checkpoints[1].statePayload);
    await expect(decodeHistoryManifestAsync(split.header,[])).rejects.toThrow('Missing history checkpoint payload');
  });
});
