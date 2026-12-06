import {useAnnotationStore} from '@/core/annotations/store';
import {listAnnotationNativeResourceIds} from '@/core/annotations/persistence';
import {listAnnotationRecoveryNativeResourceIds} from '@/core/document/annotationRecoveryDraft';
import {useHistoryStore} from '@/core/document-history/store';
import {listRegisteredHistoryJournalStores} from '@/core/document-history/journal/registry';
import {PRIMARY_HISTORY_JOURNAL_STORE_ID} from '@/adapters/history-journal/browserHistoryJournalStore';
import {IndexedDbHistoryJournalStore} from '@/adapters/history-journal/IndexedDbHistoryJournalStore';
import {nativeResourceIds,journalNativeResourceIds} from './nativeClipboardRecovery';
import {collectUnreferencedNativeClipboardSources} from './nativeClipboardSource';

/** Cleanup uses the canonical durable browser journal even when the active
 * document chose a memory fallback, plus local registered journals. */
export async function listNativeClipboardReachability():Promise<Set<string>>{
  const roots=new Set<string>();
  const include=(ids:Iterable<string>)=>{for(const id of ids)roots.add(id);};
  if(typeof indexedDB==='undefined')throw new Error('Persistent annotation and journal inventory unavailable.');
  const registered=listRegisteredHistoryJournalStores();
  const hasCanonical=registered.some(store=>store instanceof IndexedDbHistoryJournalStore
    && store.isCanonicalStore(PRIMARY_HISTORY_JOURNAL_STORE_ID));
  // An active memory journal is not a substitute for persisted recovery roots.
  // Own and close the temporary persistent connection only when one is needed.
  const temporary=hasCanonical?null:new IndexedDbHistoryJournalStore({id:PRIMARY_HISTORY_JOURNAL_STORE_ID});
  const journalRoots=async (store:(typeof registered)[number])=>[
    ...await store.listAll(),...await store.listRecoveryReferences?.()??[],
  ];
  const allJournals=Promise.all([
    ...registered.map(journalRoots),
    ...(temporary?[journalRoots(temporary).finally(()=>temporary.close())]:[]),
  ]);
  const [sidecars,recovery,journals]=await Promise.all([
    listAnnotationNativeResourceIds(),
    listAnnotationRecoveryNativeResourceIds(),
    allJournals,
  ]);
  include(sidecars);include(recovery);
  for(const manifest of journals.flat())include(journalNativeResourceIds(manifest));
  const annotations=useAnnotationStore.getState();
  include(nativeResourceIds(annotations.annotations));include(nativeResourceIds(annotations.clipboard));
  const history=useHistoryStore.getState();
  for(const transaction of [...history.undoStack,...history.redoStack]){
    include(nativeResourceIds(transaction.before.annotations));include(nativeResourceIds(transaction.after.annotations));
  }
  return roots;
}
export function cleanUnusedNativeClipboardResources(){
  return collectUnreferencedNativeClipboardSources(listNativeClipboardReachability);
}
