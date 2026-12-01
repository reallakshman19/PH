import React from 'react';
import { Modal } from '@/components/ui/Modal';
import { sortWriterElementsForDocx } from '@/core/writer-v2/export/docx/sortWriterElementsForDocx';
import { dispatchDurableWriterHelperLatest } from '@/core/writer-v2/durableWriterHelperDispatch';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import type { WriterElementBatchPatch } from '@/core/writer-v2/writerCommands';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';

function objectLabel(element: WriterElementV2) {
  const text = (element.imageCaption || element.plainText || element.tableData?.columns.map(column => column.label).filter(Boolean).join(' / ') || '')
    .replace(/\s+/g, ' ').trim();
  const type: Partial<Record<WriterElementV2['type'], string>> = {
    tableBox: 'Table', imageBox: 'Image', richTextBox: 'Writer box', richNote: 'Note', textCallout: 'Callout',
  };
  return text ? text.length > 70 ? `${text.slice(0, 67)}…` : text : type[element.type] ?? element.type;
}

export function WriterDocxOrderDialog({ onClose }: { onClose: () => void }) {
  const elements = useWriterV2Store(state => state.elements);
  const fingerprint = useWriterV2Store(state => state.currentDocumentFingerprint);
  const meta = useWriterV2Store(state => state.documentMeta);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<string>();
  const groups = React.useMemo(() => {
    const result = new Map<number, WriterElementV2[]>();
    for (const element of sortWriterElementsForDocx(elements.filter(e => !e.hidden))) {
      const page = result.get(element.pageIndex) ?? [];
      page.push(element);
      result.set(element.pageIndex, page);
    }
    return [...result];
  }, [elements]);

  const update = async (makeUpdates: (elements: WriterElementV2[]) => WriterElementBatchPatch[]) => {
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    const result = await dispatchDurableWriterHelperLatest('DOCX reading order', state => {
      if (!fingerprint || state.currentDocumentFingerprint !== fingerprint || state.editingId) return null;
      const updates = makeUpdates(state.elements);
      return updates.length ? { type: 'BATCH_UPDATE_WRITER_ELEMENTS', updates } : null;
    });
    setBusy(false);
    setMessage(result.changed ? 'DOCX settings saved.' : 'Settings were not saved. Finish any active edit and try again.');
  };

  const move = (page: number, id: string, step: number) => void update(latest => {
    const ordered = sortWriterElementsForDocx(latest.filter(e => e.pageIndex === page));
    const visible = ordered.filter(e => !e.hidden);
    const source = visible.findIndex(e => e.id === id);
    const target = visible[source + step];
    if (source < 0 || !target) return [];
    const i = ordered.indexOf(visible[source]), j = ordered.indexOf(target);
    [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    // Hidden rows keep their position if they are made visible again.
    return ordered.flatMap((e, rank) => e.docxOrder !== rank ? [{ id: e.id, patch: { docxOrder: rank } }] : []);
  });

  return (
    <Modal isOpen onClose={busy ? () => undefined : onClose} title="DOCX reading order" size="2xl">
      <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
        Reorder visible objects on the same source page without moving them on the canvas. Pages stay in order. Word handles automatic page breaks.
      </p>
      {meta?.mode === 'blankDocument' && <p className="mb-3 text-xs text-slate-500">
        Manually added pages, including empty ones, are kept. Auto-flow preview pages are not exported as manual breaks.
      </p>}
      {groups.length === 0 && <p className="text-sm">No visible Writer objects.</p>}
      <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-2">
        {groups.map(([page, rows]) => <section key={page} aria-label={`DOCX source page ${page + 1}`}>
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Source page {page + 1}</h3>
            <button type="button" disabled={busy || !rows.some(e => e.docxOrder !== undefined)} className="text-xs text-blue-700 disabled:text-slate-500 dark:text-blue-300"
              onClick={() => void update(latest => latest.filter(e => e.pageIndex === page && e.docxOrder !== undefined)
                .map(e => ({ id: e.id, patch: { docxOrder: undefined } })))}>
              Restore automatic order
            </button>
          </div>
          <ol className="divide-y rounded border border-slate-200 dark:border-slate-700">
            {rows.map((element, index) => {
              const label = objectLabel(element);
              return <li key={element.id} className="flex flex-wrap items-center justify-between gap-2 p-2 text-sm">
                <span className="min-w-0 flex-1 break-words">{index + 1}. {label}</span>
                <div className="flex items-center gap-2">
                  <button type="button" aria-label={`Move ${label} up`} disabled={busy || index === 0} onClick={() => move(page, element.id, -1)} className="rounded border px-2 disabled:opacity-40">↑</button>
                  <button type="button" aria-label={`Move ${label} down`} disabled={busy || index === rows.length - 1} onClick={() => move(page, element.id, 1)} className="rounded border px-2 disabled:opacity-40">↓</button>
                </div>
                {index > 0 ? <label className="text-xs">
                  <input type="checkbox" checked={element.docxPageBreakBefore === true} disabled={busy}
                    aria-label={`Start ${label} on a new Word page`}
                    onChange={event => {
                      const checked = event.currentTarget.checked;
                      void update(latest => latest.some(e => e.id === element.id && e.pageIndex === page && !e.hidden)
                        ? [{ id: element.id, patch: { docxPageBreakBefore: checked || undefined } }] : []);
                    }} /> Start on new Word page
                </label> : <span className="text-xs text-slate-500">Starts this source page</span>}
              </li>;
            })}
          </ol>
        </section>)}
      </div>
      <div className="mt-4 flex justify-between gap-2">
        <span role="status" className="text-sm">{busy ? 'Saving…' : message}</span>
        <button type="button" disabled={busy} onClick={onClose} className="rounded border px-3 py-1 text-sm">Done</button>
      </div>
    </Modal>
  );
}
