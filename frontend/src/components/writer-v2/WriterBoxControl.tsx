import React from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, PanelTop, SlidersHorizontal } from 'lucide-react';
import { ColorPickerPopover } from '@/components/ui/ColorPickerPopover';
import { useSessionStore } from '@/core/session/store';
import { useToastStore } from '@/core/toast/store';
import { useActiveEditorStore } from '@/core/writer-v2/activeEditorStore';
import { flushWriterEditorForSave } from '@/core/writer-v2/editor/flushWriterEditor';
import { captureDocumentMutationOwner, isDocumentSessionOwnerCurrent } from '@/core/session/mutationOwner';
import { resolveWriterPersistenceAdapter } from '@/core/writer-v2/persistence/writerPersistenceRuntime';
import { loadWriterSessionFromPersistence } from '@/core/writer-v2/persistence/writerPersistenceController';
import { ensureRichTextEditing } from '@/core/writer-v2/ensureRichTextEditing';
import { fitWriterTextBoxToPageWidth } from '@/core/writer-v2/writerGeometryActions';
import { fitRichBoxToContentById } from '@/core/writer-v2/writerRichBoxFitActions';
import {
  applyRichBoxStylePreset,
  getActiveRichBoxStyleTarget,
  patchActiveRichBoxStyle,
  WRITER_RICH_BOX_STYLE_PRESETS,
  type WriterRichBoxStylePresetId,
} from '@/core/writer-v2/writerRichBoxStyleActions';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';

const control = 'border border-[var(--writer-border)] bg-[var(--writer-surface)] text-[var(--writer-text)] hover:bg-[var(--writer-surface-subtle)] focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50';
const action = control + ' w-full rounded-md px-2 py-1.5 text-left';
const field = 'rounded border border-[var(--writer-border)] bg-[var(--writer-surface)] px-1.5 py-1 text-[var(--writer-text)]';

type WriterBoxPopup = 'options' | 'style';

export function WriterBoxControl() {
  const editor = useActiveEditorStore(state => state.activeEditor);
  const editingId = useWriterV2Store(state => state.editingId);
  const target = useWriterV2Store(getActiveRichBoxStyleTarget);
  const selectedTarget = target && !editingId;
  const blankPage = useWriterV2Store(state => state.documentMeta?.mode === 'blankDocument');
  const fingerprint = useWriterV2Store(state => state.currentDocumentFingerprint);
  const documentKey = useSessionStore(state => state.documentKey);
  const hasPdf = useSessionStore(state => Boolean((state.workingBytes ?? state.originalBytes) && state.pageCount && state.documentKey));
  const available = blankPage ? !documentKey : hasPdf && (!fingerprint || fingerprint === documentKey);
  const [busy, setBusy] = React.useState(false);
  const [popup, setPopup] = React.useState<{ owner: string; kind: WriterBoxPopup } | null>(null);
  const opening = React.useRef(false);
  const owner = documentKey ?? fingerprint ?? '';
  const openKind = available && popup?.owner === owner ? popup.kind : null;
  const optionsTrigger = React.useRef<HTMLButtonElement>(null);
  const styleTrigger = React.useRef<HTMLButtonElement>(null);
  const activeTrigger = openKind === 'style' ? styleTrigger : optionsTrigger;
  const panel = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  const panelLabel = openKind === 'style' ? 'Style & Fit' : 'Writer Box options';
  const panelId = id + '-' + openKind;

  const close = React.useCallback((restoreFocus: boolean) => {
    setPopup(null);
    if (restoreFocus) activeTrigger.current?.focus({ preventScroll: true });
  }, [activeTrigger]);

  const togglePopup = (kind: WriterBoxPopup) => {
    if (openKind === kind) close(true);
    else setPopup({ owner, kind });
  };

  React.useLayoutEffect(() => {
    if (!openKind) return;
    const position = () => {
      if (!activeTrigger.current || !panel.current) return;
      const rect = activeTrigger.current.getBoundingClientRect();
      const width = Math.min(280, window.innerWidth - 16);
      const below = window.innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const useAbove = below < 260 && above > below;
      Object.assign(panel.current.style, {
        width: width + 'px',
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + 'px',
        top: useAbove ? 'auto' : rect.bottom + 4 + 'px',
        bottom: useAbove ? window.innerHeight - rect.top + 4 + 'px' : 'auto',
        maxHeight: Math.max(0, useAbove ? above : below) + 'px',
      });
    };
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target)
        && !optionsTrigger.current?.contains(event.target)
        && !styleTrigger.current?.contains(event.target)) close(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    position();
    panel.current?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [openKind, activeTrigger, close]);

  const startBox = async (starter: boolean) => {
    if (!available || opening.current) return;
    const startOwner = captureDocumentMutationOwner();
    opening.current = true;
    setBusy(true);
    setPopup(null);
    try {
      if (starter && editingId) await flushWriterEditorForSave();
      const writer = useWriterV2Store.getState();
      if (!isDocumentSessionOwnerCurrent(startOwner) || writer.currentDocumentFingerprint !== fingerprint
        || (starter && writer.editingId)) return;
      if (!writer.currentDocumentFingerprint && documentKey) {
        await loadWriterSessionFromPersistence(documentKey, resolveWriterPersistenceAdapter());
        if (!isDocumentSessionOwnerCurrent(startOwner) || useWriterV2Store.getState().currentDocumentFingerprint !== documentKey) return;
      }
      writer.setActiveWriterTool('select');
      const box = await ensureRichTextEditing(starter ? {
        forceNew: true, starterTemplate: 'authoringCard', includeStarterTable: true,
      } : {});
      if (!box && isDocumentSessionOwnerCurrent(startOwner)) {
        useToastStore.getState().addToast({ type: 'info', title: 'Writer Box not opened', message: 'Check the current page and selection, then try again.' });
      }
    } catch {
      if (isDocumentSessionOwnerCurrent(startOwner)) {
        useToastStore.getState().addToast({ type: 'error', title: 'Writer Box not opened', message: 'The editor could not open the new box. Any open edit was kept.' });
      }
    } finally {
      opening.current = false;
      setBusy(false);
    }
  };

  const finish = async () => {
    if (opening.current) return;
    opening.current = true;
    setBusy(true);
    const editOwner = captureDocumentMutationOwner();
    try {
      await flushWriterEditorForSave();
    } catch {
      if (isDocumentSessionOwnerCurrent(editOwner) && useWriterV2Store.getState().editingId === editingId) {
        useToastStore.getState().addToast({ type: 'error', title: 'Writer edit still open', message: 'The latest edit could not be saved. Retry Finish Editing.' });
      }
    } finally {
      opening.current = false;
      setBusy(false);
    }
  };

  const active = Boolean(editingId && editor);
  const label = active ? 'Finish Editing' : busy || editingId ? 'Opening editor'
    : selectedTarget ? 'Edit selected box' : 'New Writer Box';

  return (
    <>
      <div role="group" aria-label="Writer Box" data-writer-box-control className="inline-flex shrink-0 items-stretch whitespace-nowrap text-xs font-semibold">
        <button type="button" className={control + ' inline-flex min-h-8 max-md:min-h-11 items-center gap-1.5 rounded-l-md px-2'} disabled={!available || busy || Boolean(editingId && !editor)} onClick={() => {
          if (active) void finish();
          else void startBox(false);
        }}>
          <PanelTop size={15} aria-hidden="true" />{label}
        </button>
        <button ref={optionsTrigger} type="button" className={control + ' -ml-px inline-grid min-w-9 max-md:min-w-11 place-items-center rounded-r-md'}
          aria-label="Writer Box options" aria-haspopup="dialog" aria-controls={openKind === 'options' ? panelId : undefined} aria-expanded={openKind === 'options'}
          disabled={!available || busy} onClick={() => togglePopup('options')}>
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      </div>
      <button ref={styleTrigger} type="button"
        className={control + ' ml-1 inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-semibold max-md:min-h-11'}
        aria-haspopup="dialog" aria-controls={openKind === 'style' ? panelId : undefined} aria-expanded={openKind === 'style'}
        disabled={!available || busy} onClick={() => togglePopup('style')}>
        <SlidersHorizontal size={15} aria-hidden="true" />Style &amp; Fit<ChevronDown size={13} aria-hidden="true" />
      </button>
      {openKind && createPortal(
        <div key={openKind} ref={panel} id={panelId} tabIndex={-1} role="dialog" aria-label={panelLabel}
          className="fixed z-[260] grid content-start gap-2 overflow-y-auto rounded-lg border border-[var(--writer-border)] bg-[var(--writer-surface)] p-3 text-xs text-[var(--writer-text)] shadow-xl">
          {openKind === 'options'
            ? <button type="button" className={action} onClick={() => { void startBox(true); }}>New starter box with table</button>
            : target
              ? <WriterBoxStyle key={target.id} target={target} blankPage={blankPage} />
              : <p className="text-[var(--writer-text-muted)]">Select a Writer box to change its style or size.</p>}
          <button type="button" className={action} onClick={() => close(true)}>Close</button>
        </div>, document.body,
      )}
    </>
  );
}

function WriterBoxStyle({ target, blankPage }: { target: WriterElementV2; blankPage: boolean }) {
  const { style } = target;
  const patch = (value: Partial<WriterElementV2['style']>) => { void patchActiveRichBoxStyle(value, target); };
  return (
    <>
      <select aria-label="Writer box style preset" defaultValue="" className={field} onChange={event => {
        const value = event.currentTarget.value as WriterRichBoxStylePresetId;
        if (value) void applyRichBoxStylePreset(value, target);
        event.currentTarget.value = '';
      }}>
        <option value="">Apply preset…</option>
        {WRITER_RICH_BOX_STYLE_PRESETS.map(preset => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
      </select>
      <button type="button" className={action} onClick={() => { void fitRichBoxToContentById(target.id); }}>Fit content height</button>
      {blankPage && target.type === 'richTextBox' && <button type="button" className={action}
        onMouseDown={event => event.preventDefault()} onClick={() => { void fitWriterTextBoxToPageWidth(target.id); }}>Fit to page width</button>}
      <div className="flex items-center gap-2">
        <ColorPickerPopover label="Fill" value={style.backgroundColor ?? '#ffffff'} onChange={backgroundColor => patch({ backgroundColor })} />
      </div>
      <div className="flex items-center gap-2">
        <ColorPickerPopover label="Border" value={style.borderColor ?? '#2563eb'} onChange={borderColor => patch({ borderColor })} />
        <input aria-label="Writer box border width" type="number" min={0} max={20} value={style.borderWidth ?? 1}
          className={field + ' w-14'} onChange={event => patch({ borderWidth: Number(event.currentTarget.value) })} />
      </div>
      <label className="flex items-center gap-2">Padding
        <input aria-label="Writer box padding" type="number" min={0} max={60} value={style.padding ?? 8}
          className={field + ' w-14'} onChange={event => patch({ padding: Number(event.currentTarget.value) })} />
      </label>
      <label className="flex items-center gap-2">Opacity
        <input aria-label="Writer box opacity" type="range" min={0} max={1} step={0.05} value={style.opacity ?? 1}
          className="min-w-0 flex-1" onChange={event => patch({ opacity: Number(event.currentTarget.value) })} />
        <span>{Math.round((style.opacity ?? 1) * 100)}%</span>
      </label>
    </>
  );
}
