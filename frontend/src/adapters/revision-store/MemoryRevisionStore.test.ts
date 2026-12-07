import { describe, expect, it } from 'vitest';

import { MemorySource } from '@/adapters/document-source/MemorySource';
import type { DocumentSource } from '@/core/document-source/types';
import { MemoryRevisionStore } from './MemoryRevisionStore';

describe('MemoryRevisionStore', () => {
  it('shares exact unchanged chunks across revisions without retaining an ancestor chain',async()=>{
    const store=new MemoryRevisionStore({id:'chunked-memory',chunkBytes:4});
    const first=Uint8Array.from([1,2,3,4,5,6,7,8]),second=Uint8Array.from([1,2,3,4,9,6,7,8,10,11]);
    await store.commit({revisionId:'a',source:new MemorySource({id:'a',bytes:first})});
    await store.commit({revisionId:'b',source:new MemorySource({id:'b',bytes:second})});
    expect(store.retainedChunkBytes()).toBe(14);
    const before=await store.open('a'),after=await store.open('b');
    expect(await after.read(2,7)).toEqual(second.slice(2,9));
    const view=await after.read(0,4);view[0]=99;
    expect(await before.read(0,8)).toEqual(first);
    await store.remove('a');
    expect(store.retainedChunkBytes()).toBe(10);
    expect(await after.read(0,10)).toEqual(second);
    expect(await before.read(0,8)).toEqual(first);
    expect(await after.read(10,0)).toEqual(new Uint8Array());
  });
  it('commits immutable revisions and reopens caller-owned ranges', async () => {
    const store = new MemoryRevisionStore({ id: 'working-memory' });
    const source = new MemorySource({
      id: 'input',
      bytes: Uint8Array.from([1, 2, 3, 4]),
    });

    const descriptor = await store.commit({
      revisionId: 'rev-1',
      source,
    });

    expect(descriptor).toEqual({
      revisionId: 'rev-1',
      sourceId: 'revision:working-memory:rev-1',
      storeId: 'working-memory',
      storeKind: 'memory',
      size: 4,
      persistent: false,
    });
    expect(Object.isFrozen(descriptor)).toBe(true);

    const reopened = await store.open('rev-1');
    const first = await reopened.read(1, 2);
    expect(first).toEqual(Uint8Array.from([2, 3]));
    first[0] = 99;
    expect(await reopened.read(1, 2)).toEqual(
      Uint8Array.from([2, 3]),
    );
  });

  it('rejects overwrite of a committed revision id', async () => {
    const store = new MemoryRevisionStore({ id: 'working-memory' });
    const source = new MemorySource({
      id: 'input',
      bytes: Uint8Array.from([1]),
    });

    await store.commit({ revisionId: 'same', source });
    await expect(
      store.commit({ revisionId: 'same', source }),
    ).rejects.toMatchObject({
      code: 'REVISION_EXISTS',
      revisionId: 'same',
    });
  });

  it('does not publish a revision when materialization fails', async () => {
    const store = new MemoryRevisionStore({ id: 'working-memory' });
    const failing: DocumentSource = {
      id: 'failing-source',
      kind: 'memory',
      capabilities: {
        randomAccess: true,
        immutableReads: true,
        persistent: false,
      },
      async size() {
        return 4;
      },
      async read() {
        throw new Error('fixture failure');
      },
    };

    await expect(
      store.commit({
        revisionId: 'failed',
        source: failing,
      }),
    ).rejects.toMatchObject({
      code: 'COMMIT_FAILED',
      revisionId: 'failed',
    });
    expect(await store.has('failed')).toBe(false);
  });

  it('preserves cancellation semantics without publishing bytes', async () => {
    const store = new MemoryRevisionStore({ id: 'working-memory' });
    const source = new MemorySource({
      id: 'input',
      bytes: Uint8Array.from([1, 2, 3]),
    });
    const controller = new AbortController();
    controller.abort('cancel fixture');

    await expect(
      store.commit({
        revisionId: 'cancelled',
        source,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({
      code: 'OPERATION_CANCELLED',
    });
    expect(await store.has('cancelled')).toBe(false);
  });

  it('removes individual revisions and clears the store', async () => {
    const store = new MemoryRevisionStore({ id: 'working-memory' });
    const source = new MemorySource({
      id: 'input',
      bytes: Uint8Array.from([7, 8]),
    });

    await store.commit({ revisionId: 'b', source });
    await store.commit({ revisionId: 'a', source });
    await expect(
      store.listRevisionIds(),
    ).resolves.toEqual(['a', 'b']);

    await store.remove('a');

    expect(await store.has('a')).toBe(false);
    expect(await store.has('b')).toBe(true);
    await expect(
      store.listRevisionIds(),
    ).resolves.toEqual(['b']);

    await store.clear();
    expect(await store.has('b')).toBe(false);
    await expect(
      store.listRevisionIds(),
    ).resolves.toEqual([]);
    await expect(store.open('b')).rejects.toMatchObject({
      code: 'REVISION_NOT_FOUND',
    });
  });
});
