import { useWriterV2Store } from '../writerV2Store';

type Flush = () => Promise<boolean>;
let active: { id: string; flush: Flush } | undefined;

/** Only the currently mounted editor can publish live Lexical content. */
export function registerWriterEditorFlush(id: string, flush: Flush): () => void {
  const entry = { id, flush };
  active = entry;
  return () => { if (active === entry) active = undefined; };
}

export async function flushWriterEditorForSave(): Promise<void> {
  const { editingId } = useWriterV2Store.getState();
  if (!editingId) return;
  if (!active || active.id !== editingId || !await active.flush()) {
    throw new Error('Cannot safely save: finish the open Writer edit or wait for its import, then retry.');
  }
}
