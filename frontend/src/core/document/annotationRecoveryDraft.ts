import {withNativeResourceOperation,hasNativeResourceReferences} from '@/core/pdf-annotations/nativeClipboardSource';
import type { AnnotationSnapshot } from '@/core/annotations/persistence';
import { isValidNativeDeletionTombstone } from '@/core/annotations/nativeIntegrity';

/** Independent OPFS fallback for failed annotation-cache writes. Never a
 * source of native deletion/edit authority; hydration must reconcile it.
 * Retain separate disputed and working drafts rather than overwriting a
 * previously disputed cache with the source-authoritative display model. */
export type RecoveryDraftSlot = 'working' | 'disputed';
export interface AnnotationRecoveryDraft extends AnnotationSnapshot {
  version: 1;
  documentKey: string;
  slot: RecoveryDraftSlot;
  updatedAt: number;
  incomplete: boolean;
}

const pending = new Map<string, Promise<void>>();
const folderName = 'docplane-annotation-recovery';
const fileName = (key: string, slot: RecoveryDraftSlot) => encodeURIComponent(key) + '-' + slot + '.json';
const disputeArchiveName = (key: string) => encodeURIComponent(key) + '-disputed-archive.json';

function draftContent(draft: AnnotationRecoveryDraft): string {
  return JSON.stringify([draft.annotations,draft.nativeSourceKeys,draft.nativeDeletionTombstones??[],draft.incomplete]);
}

async function readDisputeArchive(dir: FileSystemDirectoryHandle, key: string): Promise<AnnotationRecoveryDraft[]> {
  try {
    const file = await (await dir.getFileHandle(disputeArchiveName(key))).getFile();
    if (!file.size) return [];
    const data: unknown = JSON.parse(await file.text());
    if (!Array.isArray(data) || !data.every(item=>validDraft(item,key,'disputed'))) {
      throw new Error('Disputed annotation recovery archive is invalid; original bytes retained.');
    }
    return data;
  } catch (cause) {
    if (cause instanceof DOMException && cause.name==='NotFoundError') return [];
    throw cause;
  }
}

async function writeDraftFile(handle: FileSystemFileHandle, content: string): Promise<void> {
  const stream = await handle.createWritable();
  try { await stream.write(content); await stream.close(); }
  catch (cause) { try { await stream.abort(); } catch { /* preserve previous file */ } throw cause; }
}

async function archiveDispute(dir: FileSystemDirectoryHandle, key: string, draft: AnnotationRecoveryDraft) {
  const archive = await readDisputeArchive(dir,key);
  if (archive.some(item=>draftContent(item)===draftContent(draft))) return;
  const handle = await dir.getFileHandle(disputeArchiveName(key),{create:true});
  await writeDraftFile(handle,JSON.stringify([...archive,draft]));
}

async function withDraftLock<T>(name: string, work: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request('docplane-recovery:' + name, work) : work();
}

async function folder(create: boolean): Promise<FileSystemDirectoryHandle> {
  if (!globalThis.navigator?.storage?.getDirectory) throw new Error('Independent recovery storage unavailable');
  return (await navigator.storage.getDirectory()).getDirectoryHandle(folderName, { create });
}

function validDraft(value: unknown, key: string, slot: RecoveryDraftSlot): value is AnnotationRecoveryDraft {
  if (!value || typeof value !== 'object') return false;
  const d = value as AnnotationRecoveryDraft;
  return d.version === 1 && d.documentKey === key && d.slot === slot
    && Number.isFinite(d.updatedAt) && typeof d.incomplete === 'boolean'
    && Array.isArray(d.annotations) && d.annotations.every(item => item && typeof item.id === 'string' && item.data && item.rect)
    && (d.nativeDeletionTombstones === undefined || (Array.isArray(d.nativeDeletionTombstones)
      && d.nativeDeletionTombstones.every(isValidNativeDeletionTombstone)))
    && (d.nativeSourceKeys === null || (Array.isArray(d.nativeSourceKeys) && d.nativeSourceKeys.every(k => typeof k === 'string')));
}

export async function readAnnotationRecoveryDraft(key: string, slot: RecoveryDraftSlot = 'working'): Promise<AnnotationRecoveryDraft | null> {
  const name = fileName(key, slot);
  await pending.get(name)?.catch(() => undefined);
  try {
    const dir = await folder(false);
    const file = await (await dir.getFileHandle(name)).getFile();
    const parsed: unknown = JSON.parse(await file.text());
    return validDraft(parsed, key, slot) ? parsed : null;
  } catch { return null; }
}

/** All retained claims for this exact source revision. The first disputed
 * slot remains backward-compatible; later distinct snapshots are exported too. */
export async function readDisputedAnnotationRecoveryDrafts(key: string): Promise<AnnotationRecoveryDraft[]> {
  const name = fileName(key,'disputed');
  await pending.get(name)?.catch(() => undefined);
  if (!globalThis.navigator?.storage?.getDirectory) return [];
  return withDraftLock(name, async () => {
    let dir: FileSystemDirectoryHandle;
    try { dir = await folder(false); }
    catch (cause) { if (cause instanceof DOMException && cause.name==='NotFoundError') return []; throw cause; }
    const archive = await readDisputeArchive(dir,key);
    try {
      const file = await (await dir.getFileHandle(name)).getFile();
      const value: unknown = JSON.parse(await file.text());
      if (!validDraft(value,key,'disputed')) throw new Error('Disputed recovery draft is invalid; original bytes retained.');
      return [value,...archive.filter(item=>draftContent(item)!==draftContent(value))];
    } catch (cause) {
      if (cause instanceof DOMException && cause.name==='NotFoundError') return archive;
      throw cause;
    }
  });
}

export async function writeAnnotationRecoveryDraft(key: string, snapshot: AnnotationSnapshot, incomplete: boolean, slot: RecoveryDraftSlot = 'working'): Promise<void> {
  const name = fileName(key, slot);
  // Capture now, not after asynchronous filesystem acquisition.
  const draft: AnnotationRecoveryDraft = { ...snapshot, version: 1, documentKey: key, slot, updatedAt: Date.now(), incomplete };
  const serialized = JSON.stringify(draft);
  const previousJob=pending.get(name)??Promise.resolve();
  const work=()=>previousJob.catch(() => undefined).then(() => withDraftLock(name, async () => {
    const dir = await folder(true);
    const handle = await dir.getFileHandle(name, { create: true });
    const previous = await handle.getFile();
    if (previous.size > 0) {
      // Preserve an earlier disputed record; do not overwrite it with the
      // reconciled display model or a different unresolved claim.
      if (slot === 'disputed') {
        let old: unknown;
        try { old = JSON.parse(await previous.text()); } catch { /* keep corrupt original intact */ }
        if (!validDraft(old,key,slot) || draftContent(old)!==draftContent(draft)) await archiveDispute(dir,key,draft);
        return;
      }
      let old: unknown;
      try { old = JSON.parse(await previous.text()); } catch { /* replace invalid fallback only */ }
      if (validDraft(old, key, slot) && old.updatedAt > draft.updatedAt) return;
    }
    const stream = await handle.createWritable();
    try {
      // Do not let a later-arriving older snapshot replace a newer one.
      // The browser commits replacement bytes only when close succeeds.
      await stream.write(serialized);
      await stream.close();
    } catch (cause) {
      try { await stream.abort(); } catch { /* preserve previous committed file */ }
      throw cause;
    }
  }));
  const job=hasNativeResourceReferences(snapshot.annotations)?withNativeResourceOperation(work):work();
  pending.set(name, job);
  const release = () => { if (pending.get(name) === job) pending.delete(name); };
  void job.then(release, release);
  return job;
}

/** Only clear a working fallback once a newer primary write is confirmed.
 * Never delete the disputed recovery slot automatically. */
export async function clearSupersededAnnotationDraft(key: string, confirmedAt: number, confirmed: AnnotationSnapshot): Promise<void> {
  const name = fileName(key, 'working');
  const job = (pending.get(name) ?? Promise.resolve()).catch(() => undefined).then(() => withDraftLock(name, async () => {
    try {
      const dir = await folder(false);
      const file = await (await dir.getFileHandle(name)).getFile();
      const value: unknown = JSON.parse(await file.text());
      if (validDraft(value, key, 'working') && !value.incomplete && value.updatedAt < confirmedAt
        && JSON.stringify(value.annotations) === JSON.stringify(confirmed.annotations)
        && JSON.stringify(value.nativeDeletionTombstones ?? []) === JSON.stringify(confirmed.nativeDeletionTombstones ?? [])) {
        await dir.removeEntry(name);
      }
    } catch { /* failed cleanup must never fail Save */ }
  }));
  pending.set(name, job);
  const release = () => { if (pending.get(name) === job) pending.delete(name); };
  void job.then(release, release);
  await job;
}

/** Resource roots across all working/disputed drafts, including older
 * archived claims. Do not interpret unreadable recovery as an empty root. */
export async function listAnnotationRecoveryNativeResourceIds():Promise<Set<string>>{
  const {nativeResourceIds}=await import('@/core/pdf-annotations/nativeClipboardRecovery');
  const ids=new Set<string>();
  if(!globalThis.navigator?.storage?.getDirectory)return ids;
  // Pending writers can be queued behind cleanup. Scan only committed roots.
  let dir:FileSystemDirectoryHandle;
  try{dir=await folder(false);}catch(cause){
    if(cause instanceof DOMException&&cause.name==='NotFoundError')return ids;
    throw cause;
  }
  const entries=(dir as unknown as {entries?:()=>AsyncIterable<[string,FileSystemHandle]>}).entries;
  if(!entries)throw new Error('Annotation recovery inventory unavailable.');
  for await(const [name,handle] of entries.call(dir)){
    const match=/^(.*)-(working|disputed|disputed-archive)\.json$/.exec(name);
    if(!match||handle.kind!=='file')continue;
    const key=decodeURIComponent(match[1]);
    const slot=match[2]==='working'?'working':'disputed';
    const file=await (handle as FileSystemFileHandle).getFile();
    if(!file.size)continue;
    const value:unknown=JSON.parse(await file.text());
    const records=match[2]==='disputed-archive'?(Array.isArray(value)?value:[null]):[value];
    for(const record of records){
      if(!validDraft(record,key,slot))throw new Error('Invalid annotation recovery inventory record: '+name);
      for(const id of nativeResourceIds(record.annotations))ids.add(id);
    }
  }
  return ids;
}
