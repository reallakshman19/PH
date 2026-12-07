import type { DonorResource, WorkerPdfOperation, WorkflowPdfOperation } from './calloutWriteProtocol';

/** Run-local handles for immutable donor inputs. No hashing or full-buffer
 * scan on each dispatch. The worker acknowledges which handles survived
 * eviction; absent handles are sent again automatically. */
export class DonorResourceSender {
  private ids = new WeakMap<Uint8Array, number>();
  private nextId = 0;
  private retained = new Set<number>();

  encode(operation: WorkflowPdfOperation): { operation: WorkerPdfOperation; donorResources: DonorResource[] } {
    const resources = new Map<number, Uint8Array>();
    const handle = (bytes: Uint8Array) => {
      let id = this.ids.get(bytes);
      if (id === undefined) { id = ++this.nextId; this.ids.set(bytes, id); }
      if (!this.retained.has(id)) resources.set(id, bytes);
      return id;
    };
    let wire: WorkerPdfOperation = operation;
    if (operation.kind === 'insert' || operation.kind === 'replace') {
      const donor = operation.donor;
      // Narrow the discriminated union explicitly (object-rest loses
      // correlation between kind and donorPage on some TS versions).
      wire = operation.kind === 'insert'
        ? { kind: 'insert', at: operation.at, donorId: handle(donor), checkpointMode: operation.checkpointMode }
        : { kind: 'replace', at: operation.at, donorPage: operation.donorPage, donorId: handle(donor), checkpointMode: operation.checkpointMode };
    } else if (operation.kind === 'append') {
      wire = { kind: 'append', donorIds: operation.donors.map(handle), checkpointMode: operation.checkpointMode };
    }
    return { operation: wire, donorResources: [...resources].map(([id, bytes]) => ({ id, bytes })) };
  }
  acknowledge(ids: readonly number[] = []): void { this.retained = new Set(ids); }
  reset(): void { this.retained.clear(); this.ids = new WeakMap(); this.nextId = 0; }
}

/** Worker-owned bounded cache. Resolve all handles before eviction so even a
 * donor larger than the cache capacity can still be processed in this request.
 * The cache controls retention only, never whether an operation may run. */
export class DonorResourceReceiver {
  private readonly entries = new Map<number, Uint8Array>();
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  constructor(maxBytes = 32 * 1024 * 1024, maxEntries = 4) {
    this.maxBytes = maxBytes;
    this.maxEntries = maxEntries;
  }

  decode(operation: WorkerPdfOperation, incoming: readonly DonorResource[] = []): WorkflowPdfOperation {
    for (const resource of incoming) {
      this.entries.delete(resource.id);
      this.entries.set(resource.id, resource.bytes);
    }
    const get = (id: number) => {
      const bytes = this.entries.get(id);
      if (!bytes) throw Error('Donor resource handle unavailable: ' + id);
      this.entries.delete(id);
      this.entries.set(id, bytes);
      return bytes;
    };
    let result: WorkflowPdfOperation;
    if (operation.kind === 'insert' && 'donorId' in operation) {
      const { donorId, ...rest } = operation;
      result = { ...rest, donor: get(donorId) };
    } else if (operation.kind === 'replace' && 'donorId' in operation) {
      const { donorId, ...rest } = operation;
      result = { ...rest, donor: get(donorId) };
    } else if (operation.kind === 'append' && 'donorIds' in operation) {
      const { donorIds, ...rest } = operation;
      result = { ...rest, donors: donorIds.map(get) };
    } else {
      result = operation;
    }
    let total = 0;
    for (const bytes of this.entries.values()) total += bytes.byteLength;
    while (this.entries.size > this.maxEntries || total > this.maxBytes) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      total -= this.entries.get(oldest)!.byteLength;
      this.entries.delete(oldest);
    }
    return result;
  }
  retainedIds(): number[] { return [...this.entries.keys()]; }
  reset(): void { this.entries.clear(); }
}
