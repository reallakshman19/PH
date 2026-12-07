import {captureRevisionChunks,ChunkedRevisionSource,type ImmutableRevisionChunks} from './immutableRevisionChunks';
import {
  isOperationCancelledError,
  throwIfAborted,
} from '@/core/cancellation/operationCancellation';
import { RevisionStoreError } from '@/core/revision-store/errors';
import type {
  CommitRevisionInput,
  RevisionStoreCapabilities,
  StoredRevision,
  WorkingRevisionStore,
} from '@/core/revision-store/types';
import {
  assertRevisionId,
  assertRevisionStoreId,
  revisionSourceId,
} from '@/core/revision-store/validation';

const MEMORY_REVISION_CAPABILITIES: Readonly<RevisionStoreCapabilities> =
  Object.freeze({
    persistent: false,
    atomicCommit: true,
    randomAccess: true,
  });

export interface MemoryRevisionStoreInput {
  id: string;
  /** Optional test/host tuning of immutable sharing granularity. */
  chunkBytes?:number;
}

/**
 * In-memory fallback for working revisions.
 *
 * Commit materializes into a private buffer before publishing it to the map,
 * so cancelled/failed writes never expose a partial revision.
 */
export class MemoryRevisionStore implements WorkingRevisionStore {
  readonly id: string;
  readonly kind = 'memory' as const;
  readonly capabilities = MEMORY_REVISION_CAPABILITIES;

  private readonly revisions = new Map<string, ImmutableRevisionChunks>();
  private latest?:string;
  private readonly chunkBytes?:number;

  constructor(input: MemoryRevisionStoreInput) {
    assertRevisionStoreId(input.id);
    this.id = input.id;
    if(input.chunkBytes!==undefined&&(!Number.isSafeInteger(input.chunkBytes)||input.chunkBytes<=0))throw new RangeError('Invalid revision chunk size.');
    this.chunkBytes=input.chunkBytes;
  }

  async commit(
    input: CommitRevisionInput,
  ): Promise<StoredRevision> {
    assertRevisionId(this.id, input.revisionId);
    if (this.revisions.has(input.revisionId)) {
      throw this.existsError(input.revisionId);
    }

    try {
      const previous=this.latest?this.revisions.get(this.latest):undefined;
      const revision=await captureRevisionChunks(input.source,previous,input.signal,this.chunkBytes);
      throwIfAborted(
        input.signal,
        'commit in-memory working revision',
      );

      if (this.revisions.has(input.revisionId)) {
        throw this.existsError(input.revisionId);
      }

      this.revisions.set(input.revisionId,revision);
      this.latest=input.revisionId;
      return this.descriptor(input.revisionId,revision.size);
    } catch (error) {
      if (
        error instanceof RevisionStoreError
        || isOperationCancelledError(error)
      ) {
        throw error;
      }
      throw new RevisionStoreError(
        'COMMIT_FAILED',
        this.id,
        `Failed to commit revision ${input.revisionId}.`,
        { revisionId: input.revisionId, cause: error },
      );
    }
  }

  async open(revisionId: string): Promise<ChunkedRevisionSource> {
    assertRevisionId(this.id, revisionId);
    const bytes = this.revisions.get(revisionId);
    if (!bytes) {
      throw this.notFoundError(revisionId);
    }

    return new ChunkedRevisionSource(revisionSourceId(this.id,revisionId),bytes);
  }

  async has(revisionId: string): Promise<boolean> {
    assertRevisionId(this.id, revisionId);
    return this.revisions.has(revisionId);
  }

  async listRevisionIds(): Promise<string[]> {
    return [...this.revisions.keys()].sort();
  }

  async remove(revisionId: string): Promise<void> {
    assertRevisionId(this.id, revisionId);
    this.revisions.delete(revisionId);
    if(this.latest===revisionId)this.latest=Array.from(this.revisions.keys()).at(-1);
  }

  async clear(): Promise<void> {
    this.revisions.clear();this.latest=undefined;
  }

  /** Advisory unique payload bytes; does not include open source handles. */
  retainedChunkBytes():number{
    const chunks=new Set<Uint8Array>();let size=0;
    for(const revision of this.revisions.values())for(const chunk of revision.chunks)if(!chunks.has(chunk)){chunks.add(chunk);size+=chunk.byteLength;}
    return size;
  }

  private descriptor(
    revisionId: string,
    size: number,
  ): StoredRevision {
    return Object.freeze({
      revisionId,
      sourceId: revisionSourceId(this.id, revisionId),
      storeId: this.id,
      storeKind: this.kind,
      size,
      persistent: false,
    });
  }

  private existsError(revisionId: string): RevisionStoreError {
    return new RevisionStoreError(
      'REVISION_EXISTS',
      this.id,
      `Revision ${revisionId} already exists and cannot be overwritten.`,
      { revisionId },
    );
  }

  private notFoundError(revisionId: string): RevisionStoreError {
    return new RevisionStoreError(
      'REVISION_NOT_FOUND',
      this.id,
      `Revision ${revisionId} does not exist.`,
      { revisionId },
    );
  }
}
