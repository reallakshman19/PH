import React from 'react';
import { createPortal } from 'react-dom';
import { Paintbrush, Settings2 } from 'lucide-react';
import { useAnnotationStore } from '@/core/annotations/store';
import { useSessionStore } from '@/core/session/store';
import { useCalloutStore } from '@/core/callout/store';
import { captureAppearance } from '@/core/annotations/appearance';
import type { AppearanceField } from '@/core/annotations/appearanceCapabilities';
import { findSimilar, planPropertyReplacement, type AppearanceScope } from '@/core/annotations/appearanceQueries';
import { beginMatchProperties, cancelMatchProperties, copyAnnotationProperties, pasteAnnotationProperties, useMatchProperties } from '@/core/annotations/matchPropertiesController';

const labels: Partial<Record<AppearanceField, string>> = {
  backgroundColor: 'Fill / note colour', borderColor: 'Stroke colour', borderWidth: 'Line width',
  borderStyle: 'Line pattern', opacity: 'Opacity', textColor: 'Text colour',
  fontSize: 'Font size', fontFamily: 'Font family', fontWeight: 'Font weight', fontStyle: 'Font style',
  textAlign: 'Text alignment', lineStartCap: 'Start cap', lineEndCap: 'End cap', arrowHead: 'Callout arrowhead',
};
const fields = Object.keys(labels) as AppearanceField[];
const buttonClass = 'inline-flex items-center gap-1 rounded px-2 py-1 text-xs whitespace-nowrap hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40';

export function MatchPropertiesControls() {
  const phase = useMatchProperties(s => s.phase);
  const message = useMatchProperties(s => s.message);
  const clipboard = useMatchProperties(s => s.clipboard);
  const annotations = useAnnotationStore(s => s.annotations);
  const selected = useAnnotationStore(s => s.selectedAnnotationIds);
  const activeId = useAnnotationStore(s => s.activeAnnotationId);
  const documentKey = useSessionStore(s => s.documentKey);
  const page = useSessionStore(s => s.viewState.currentPage);
  const pageCount = useSessionStore(s => s.pageCount);
  const [open, setOpen] = React.useState(false);
  const [chosen, setChosen] = React.useState<AppearanceField[]>(fields);
  const [criteria, setCriteria] = React.useState<AppearanceField[]>(['borderColor']);
  const [sameType, setSameType] = React.useState(true);
  const [scope, setScope] = React.useState<'page' | 'document' | 'range' | 'selection'>('page');
  const [from, setFrom] = React.useState(1);
  const [to, setTo] = React.useState(1);
  const [field, setField] = React.useState<AppearanceField>('borderColor');
  const [replacement, setReplacement] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const source = annotations.find(a => a.id === (selected.length === 1 ? selected[0] : activeId) && selected.includes(a.id));
  const snapshot = source ? captureAppearance(source) : null;
  const available = snapshot ? fields.filter(f => snapshot.properties[f] !== undefined) : [];
  const resolvedScope: AppearanceScope = scope === 'page' ? { kind: 'page', page } : scope === 'range'
    ? { kind: 'range', from: Math.max(1, Math.min(pageCount || 1, from)), to: Math.max(1, Math.min(pageCount || 1, to)) }
    : scope === 'selection' ? { kind: 'selection', ids: selected } : { kind: 'document' };
  const effectiveCriteria = criteria.filter(f => available.includes(f));
  const similar = open && snapshot ? findSimilar(annotations, resolvedScope, snapshot, { fields: effectiveCriteria, sameType }) : [];
  const replacements = open && snapshot ? planPropertyReplacement(annotations, resolvedScope, snapshot, field, replacement, sameType) : [];
  React.useEffect(() => { setOpen(false); setNotice(''); }, [documentKey]);
  React.useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);
  const start = () => {
    setOpen(false);
    useCalloutStore.getState().setActiveTool('select');
    beginMatchProperties(chosen);
  };
  return <div className="flex items-center gap-1 shrink-0">
    <button type="button" className={buttonClass} disabled={!documentKey || (phase === 'idle' && !chosen.length)} aria-pressed={phase !== 'idle'}
      title="Match annotation appearance" onClick={() => phase === 'idle' ? start() : cancelMatchProperties()}>
      <Paintbrush className="w-4 h-4" />{phase === 'idle' ? 'Match Properties' : 'Done'}
    </button>
    <button type="button" className={buttonClass} disabled={!documentKey} title="Property tools and settings"
      aria-label="Property tools and settings" onClick={() => { setOpen(true); setNotice(''); }}>
      <Settings2 className="w-4 h-4"/>
    </button>
    {phase !== 'idle' && <span role="status" className="text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">{message}</span>}
    {open && createPortal(
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30 p-3" onMouseDown={e => { if (e.target === e.currentTarget) setOpen(false); }}>
        <section role="dialog" aria-label="Annotation property tools" aria-modal="true" className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded bg-white dark:bg-slate-900 p-4 text-sm shadow-lg space-y-3">
          <div className="flex items-center justify-between"><h2 className="font-semibold">Property tools</h2><button className={buttonClass} onClick={() => setOpen(false)}>Close</button></div>
          <div className="flex flex-wrap gap-2">
            <button className={buttonClass} disabled={selected.length !== 1 || !source} onClick={() => setNotice(copyAnnotationProperties() ? 'Properties copied.' : 'No transferable properties.')}>Copy Properties</button>
            <button className={buttonClass} disabled={!clipboard || !selected.length || busy} onClick={async () => {
              setBusy(true); try { setNotice(await pasteAnnotationProperties() ? 'Properties pasted.' : 'No compatible changes.'); } finally { setBusy(false); }
            }}>Paste Properties</button>
            <button className={buttonClass} disabled={!chosen.length} onClick={start}>Start Match</button>
          </div>
          <fieldset><legend className="font-medium">Match fields</legend>
            <div className="grid grid-cols-2 gap-1">{fields.map(f => <label key={f} className="flex gap-1 items-center text-xs">
              <input type="checkbox" checked={chosen.includes(f)} onChange={e => setChosen(old => e.target.checked ? [...old, f] : old.filter(x => x !== f))}/>{labels[f]}
            </label>)}</div>
          </fieldset>
          <hr/>
          <p className="text-xs">Select a source object. For a multi-selection, the active object supplies the search properties.</p>
          <label className="flex gap-2 items-center">Scope <select value={scope} onChange={e => setScope(e.target.value as typeof scope)}>
            <option value="page">Current page</option><option value="document">Entire document</option><option value="range">Page range</option><option value="selection">Selection</option>
          </select></label>
          {scope === 'range' && <div className="flex gap-2"><label>From <input className="w-16" type="number" min={1} max={pageCount} value={from} onChange={e => setFrom(Number(e.target.value))}/></label><label>To <input className="w-16" type="number" min={1} max={pageCount} value={to} onChange={e => setTo(Number(e.target.value))}/></label></div>}
          <label className="flex gap-2"><input type="checkbox" checked={sameType} onChange={e => setSameType(e.target.checked)}/>Same object type</label>
          <fieldset><legend className="font-medium">Select Similar criteria</legend>
            <div className="grid grid-cols-2 gap-1">{available.map(f => <label key={f} className="flex gap-1 items-center text-xs">
              <input type="checkbox" checked={criteria.includes(f)} onChange={e => setCriteria(old => e.target.checked ? [...old, f] : old.filter(x => x !== f))}/>{labels[f]}
            </label>)}</div>
          </fieldset>
          <button className={buttonClass} disabled={!snapshot || !similar.length} onClick={() => { cancelMatchProperties(); useAnnotationStore.getState().setSelection(similar.map(a => a.id)); setOpen(false); }}>Select Similar ({similar.length})</button>
          <hr/>
          <div className="font-medium">Find and Replace Property</div>
          <select aria-label="Property to replace" value={field} onChange={e => { setField(e.target.value as AppearanceField); setReplacement(''); }}>
            {!available.includes(field) && <option value={field}>Choose property</option>}
            {available.map(f => <option key={f} value={f}>{labels[f]}</option>)}
          </select>
          <p className="text-xs">Find: {String(snapshot?.properties[field] ?? '—')}</p>
          <input aria-label="Replacement value" className="w-full rounded border p-1" value={replacement} onChange={e => setReplacement(e.target.value)} placeholder="Replacement (e.g. #ff0000, 2, dashed)"/>
          <button className={buttonClass} disabled={!replacements.length || busy} onClick={async () => {
            setBusy(true); try { setNotice(await useAnnotationStore.getState().applyAppearancePatches(replacements, 'Replace annotation properties') ? 'Replacement applied.' : 'No changes applied.'); } finally { setBusy(false); }
          }}>Replace ({replacements.length})</button>
          <p role="status" className="text-xs">{notice}</p>
        </section>
      </div>, document.body)}
  </div>;
}
