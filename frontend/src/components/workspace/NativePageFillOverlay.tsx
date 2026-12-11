import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { pageFillToolbarSlot } from './pageFillToolbarSlot';
import { PaintBucket } from 'lucide-react';
import { useSessionStore, getDocumentSessionGeneration } from '@/core/session/store';
import { pageFillRequests } from './pageFillRequests';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { readNativePageFills, editNativePageFill } from '@/adapters/pdf-mutation/PdfLibNativePageFillEdit';
import { nativeFillHex, type NativePageFill, type NativePageFillEdit } from '@/core/pdf-content-stream/nativePageFills';
import { captureDocumentMutationOwner, assertDocumentMutationOwner } from '@/core/session/mutationOwner';
import { initialMacroPageLineage } from '@/core/macro/pageLineage';
import { commandBus } from '@/core/commands/bus';
import { materializePdfCommand } from '@/core/commands/types';
import { useToastStore } from '@/core/toast/store';

type Hit = { fill: NativePageFill; x: number; y: number; width: number; height: number };
type Props = { doc: PDFDocumentProxy; bytes: Uint8Array | null; revisionId: string;
  pageId: string | null; pageNumber: number; scale: number; enabled: boolean; onSelect: () => void };
const stop = (event: React.SyntheticEvent) => event.stopPropagation();

type Inventory = { bytes: Uint8Array; revisionId: string; pageId: string; pageNumber: number; fills: NativePageFill[] };
const cache = new WeakMap<Uint8Array, Map<string, Promise<NativePageFill[]>>>();
function readCached(bytes: Uint8Array, revisionId: string, pageId: string, pageNumber: number) {
  let pages = cache.get(bytes);
  if (!pages) { pages = new Map(); cache.set(bytes, pages); }
  const key = JSON.stringify([revisionId, pageId, pageNumber]);
  let pending = pages.get(key);
  if (!pending) {
    pending = readNativePageFills(bytes, { revisionId, pageId, pageIndex: pageNumber - 1 });
    pages.set(key, pending);
    void pending.catch(() => pages?.delete(key));
  }
  return pending;
}

export function NativePageFillOverlay({ doc, bytes, revisionId, pageId, pageNumber, scale, enabled, onSelect }: Props) {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [geometry, setGeometry] = useState<{ inventory: Inventory; scale: number; hits: Hit[] } | null>(null);
  const generation = useSessionStore(getDocumentSessionGeneration);
  const currentPage=useSessionStore(state=>state.viewState.currentPage);
  const toolbar=useSyncExternalStore(pageFillToolbarSlot.subscribe,pageFillToolbarSlot.read);
  const isCurrent=currentPage===pageNumber;
  const [, refreshRequest] = useState(0);
  const request = pageId ? pageFillRequests.read(generation, pageId) : undefined;
  const mode = request?.visible ?? false;
  const [requestAttempt, setRequestAttempt] = useState(0);
  const [failure, setFailure] = useState<{ bytes: Uint8Array; revisionId: string; pageId: string; pageNumber: number; attempt: number } | null>(null);
  const requested = request !== undefined;
  const failed = requested && failure?.bytes === bytes && failure.revisionId === revisionId &&
    failure.pageId === pageId && failure.pageNumber === pageNumber && failure.attempt === requestAttempt;
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dx, setDx] = useState('');
  const [dy, setDy] = useState('');
  const [color, setColor] = useState('');
  const toast = useToastStore(state => state.addToast);
  useEffect(() => {
    if (!enabled || !requested || !bytes || !pageId) return;
    let active = true;
    void readCached(bytes, revisionId, pageId, pageNumber).then(fills => {
      if (active) setInventory({ bytes, revisionId, pageId, pageNumber, fills });
    }).catch(() => { if (active) {
      setInventory(null);
      setFailure({ bytes, revisionId, pageId, pageNumber, attempt: requestAttempt });
    } });
    return () => { active = false; };
  }, [bytes, revisionId, pageId, pageNumber, enabled, requested, requestAttempt]);
  const current = enabled && requested && inventory?.bytes === bytes && inventory.revisionId === revisionId &&
    inventory.pageId === pageId && inventory.pageNumber === pageNumber ? inventory : null;
  useEffect(() => {
    if (!current) return;
    let active = true;
    void doc.getPage(pageNumber).then(page => {
      const viewport = page.getViewport({ scale });
      const hits = current.fills.map(fill => {
        const b = fill.visibleBounds;
        const [a,c,d,e] = viewport.convertToViewportRectangle([b.left,b.bottom,b.right,b.top]);
        return { fill, x: Math.min(a,d), y: Math.min(c,e), width: Math.abs(d-a), height: Math.abs(e-c) };
      });
      if (active) setGeometry({ inventory: current, scale, hits });
    }).catch(() => { if (active) setGeometry(null); });
    return () => { active = false; };
  }, [doc, current, pageNumber, scale]);
  const hits = current && geometry?.inventory === current && geometry.scale === scale ? geometry.hits : [];
  const hit = hits.find(item => item.fill.id === selected);
  if (!enabled || !bytes || !pageId) return null;
  const activeMode = requested && mode && isCurrent;
  const loadState = !requested ? 'idle' : failed ? 'error' : current ? 'ready' : 'loading';
  const commit = async (edit: NativePageFillEdit) => {
    if (!hit || !bytes || !pageId || busy) return;
    const owner = captureDocumentMutationOwner();
    setBusy(true);
    try {
      assertDocumentMutationOwner(owner);
      if (owner.session.workingBytes !== bytes || owner.session.documentKey !== revisionId)
        throw Error('The current PDF has changed.');
      const output = await editNativePageFill(bytes, { revisionId, pageId, pageIndex: pageNumber-1 }, hit.fill, edit);
      assertDocumentMutationOwner(owner);
      const resourceId = 'native-page-fill';
      const reason = edit.kind === 'remove' ? 'Remove embedded page fill' : edit.kind === 'move' ? 'Move embedded page fill' : 'Recolor embedded page fill';
      const result = await commandBus.execute({ workingBytes: bytes,
        command: materializePdfCommand({ type: 'APPLY_WORKING_COPY', payload: {
          binaryResourceId: resourceId, reason, nextPageCount: owner.session.pageCount,
          pageLineage: initialMacroPageLineage(owner.session.pageCount),
          // A local paint edit does not request navigation to the edited page.
          // The shared transaction retains the reader's existing physical page anchor.
          selectedPages: owner.session.selectedPages,
        } }, 'document-workspace', revisionId), resources: { binaries: { [resourceId]: output } } });
      if (!result.success || !result.mutated) throw Error(result.error?.message ?? result.message);
      setSelected(null);
      toast({ type: 'success', title: reason, message: 'Original page content updated. Use Undo to revert.' });
    } catch (error) {
      toast({ type: 'error', title: 'Native page fill edit not applied', message: String(error) });
    } finally { setBusy(false); }
  };
  return <>
    {isCurrent && toolbar && createPortal(<button type="button" data-testid="native-page-fills-toggle" data-page-number={pageNumber}
        onPointerDown={stop} onMouseDown={stop} onDoubleClick={stop} data-revision-id={revisionId}
        data-load-state={loadState} aria-pressed={activeMode} aria-busy={loadState === 'loading'}
        title={loadState === 'idle' ? 'Load embedded page fills on this page' : 'Show or hide embedded page fills'}
        className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-xs text-slate-800 dark:text-white"
        onClick={(event) => {
          event.stopPropagation();
          if (!requested || failed) {
            pageFillRequests.set(generation, pageId, true);
            setRequestAttempt(value => value + 1);
          } else pageFillRequests.set(generation, pageId, !mode);
          refreshRequest(value => value + 1);
          setSelected(null);
          onSelect();
        }}>
        <PaintBucket size={14} aria-hidden="true" />
        {loadState === 'idle' ? 'Load page fills' : loadState === 'loading' ? 'Loading page fills…' :
          loadState === 'error' ? 'Retry page fills' : 'Page fills (' + current!.fills.length + ')'}
      </button>,toolbar)}
      {activeMode && hit && <div className="absolute right-1 top-1 z-[45] w-56 rounded border bg-white p-2 text-xs text-slate-800 shadow dark:bg-slate-800 dark:text-white"
      onPointerDown={stop} onMouseDown={stop} onClick={stop} onDoubleClick={stop}>
        <p className="font-semibold">Embedded page fill</p>
        <p>Original vector paint, not a PDF annotation.</p>
        <label className="mt-2 flex items-center gap-2">Color
          <input aria-label="Fill color" type="color" value={color || nativeFillHex(hit.fill.fillRgb)}
            onChange={e => setColor(e.target.value)} />
        </label>
        <button className="mt-1 rounded border px-2 py-1" disabled={busy || !color}
          onClick={() => void commit({ kind: 'recolor', color })}>Apply color</button>
        <div className="mt-2 flex gap-1">
          <input className="w-20 rounded border bg-transparent p-1" type="number" aria-label="Move X in PDF points"
            placeholder="X (pt)" value={dx} onChange={e => setDx(e.target.value)} />
          <input className="w-20 rounded border bg-transparent p-1" type="number" aria-label="Move Y in PDF points"
            placeholder="Y (pt)" value={dy} onChange={e => setDy(e.target.value)} />
        </div>
        <button className="mt-1 rounded border px-2 py-1" disabled={busy || !dx.trim() || !dy.trim()}
          onClick={() => void commit({ kind: 'move', dx: Number(dx), dy: Number(dy) })}>Move</button>
        <button className="ml-1 rounded border px-2 py-1 text-red-600" disabled={busy}
          onClick={() => void commit({ kind: 'remove' })}>Remove fill</button>
      </div>}
    {activeMode && hits.map((item, index) => <button key={item.fill.id} type="button"
      data-testid="native-page-fill-hit" data-fill-color={nativeFillHex(item.fill.fillRgb)}
      aria-label={'Embedded page fill ' + (index + 1) + ' ' + nativeFillHex(item.fill.fillRgb)}
      aria-pressed={selected === item.fill.id}
      className={'absolute z-40 border bg-transparent ' + (selected === item.fill.id ? 'border-blue-600 ring-2 ring-blue-400' : 'border-dashed border-sky-500')}
      style={{ left: item.x, top: item.y, width: item.width, height: item.height }}
      onPointerDown={stop} onMouseDown={stop} onDoubleClick={stop}
      onClick={e => { e.stopPropagation(); setSelected(item.fill.id); setColor(''); setDx(''); setDy(''); onSelect(); }}/>)}
  </>;
}
