import { useState } from 'react';
import { DEFAULT_NTS_JOIN_MM, joinKey, validNtsLimit, type JoinCandidate, type NtsJoin } from '@/core/pipe-join/ntsJoin';
import { applyNtsJoinPreview, captureNtsJoinPreview, isNtsJoinPreviewCurrent, undoNtsJoinBatch, type NtsJoinPreview } from '@/core/pipe-join/ntsJoinStore';

export function NtsJoinPanel({ joins, canUndo, stale, staleGeometry, onHighlight, onOpenSaveProject }: {
  joins: readonly NtsJoin[];
  canUndo: boolean;
  stale: boolean;
  staleGeometry?: boolean;
  onHighlight: (join: JoinCandidate | null) => void;
  onOpenSaveProject?: () => void;
}) {
  const [limit, setLimit] = useState(String(DEFAULT_NTS_JOIN_MM));
  const [preview, setPreview] = useState<NtsJoinPreview | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState('');
  const [sheetDetail, setSheetDetail] = useState<NtsJoin | null>(null);
  const current = preview && isNtsJoinPreviewCurrent(preview);
  const rows = current ? preview.result.candidates : [];
  const ready = rows.filter(c => c.reason === 'ready');
  const reset = () => {
    setPreview(null);
    setSelected(new Set());
    setSheetDetail(null);
    onHighlight(null);
  };
  const button = 'rounded border px-2 py-1 disabled:opacity-40';
  const detail = sheetDetail && (rows.some(row => row === sheetDetail) || joins.includes(sheetDetail)) ? sheetDetail : joins[0];
  const annotationById = current ? new Map(preview.annotations.map(a => [a.id,a])) : new Map();
  return (
    <section aria-label="NTS Auto Join" className="max-h-[42%] shrink-0 overflow-auto border-b bg-white p-2 text-xs text-slate-800 dark:bg-slate-900 dark:text-slate-100">
      <div className="font-semibold">NTS Auto Join · sheet review only</div>
      <p>Same-page open ends in Canvas/MTO only. Sheet millimetres, not model distance. Joins are dashed review marks, not pipe or export geometry.</p>
      {staleGeometry && <p role="alert">Canvas geometry changed. Previous joins are withheld. Run a fresh preview.</p>}
      {stale && <p role="alert">Existing joins belong to an earlier PDF revision and won’t be included in its replacement ZIP.</p>}
      <div className="flex flex-wrap items-center gap-2 py-1">
        <label>Sheet tolerance (mm) <input aria-label="Sheet tolerance in millimetres" type="number" min="0.01" max="6" step="any"
          value={limit} className="w-20 rounded border px-1"
          onChange={event => { setLimit(event.target.value); reset(); setMessage(''); }} /></label>
        <button type="button" className={button} disabled={!validNtsLimit(Number(limit))}
          onClick={() => {
            reset(); setMessage('');
            try { setPreview(captureNtsJoinPreview(Number(limit))); }
            catch (err) { setMessage(err instanceof Error ? err.message : 'Preview failed.'); }
          }}>Preview joins</button>
        <button type="button" className={button} disabled={!ready.length}
          onClick={() => setSelected(new Set(ready.map(joinKey)))}>Select ready</button>
        <button type="button" className={button} disabled={!current || !selected.size || stale}
          onClick={() => {
            if (!preview) return;
            try {
              applyNtsJoinPreview(preview, selected);
              setMessage(`${selected.size} review ${selected.size === 1 ? 'join' : 'joins'} applied.`);
              reset();
            } catch (err) { setMessage(err instanceof Error ? err.message : 'Join failed.'); }
          }}>Apply checked</button>
        <button type="button" className={button} disabled={!canUndo}
          onClick={() => { undoNtsJoinBatch(); reset(); setMessage('Last join batch undone.'); }}>Undo join batch</button>
        {joins.length > 0 && onOpenSaveProject && <button type="button" className={button} onClick={onOpenSaveProject}>Go to Save Project</button>}
      </div>
      <div role="status">{joins.length} review {joins.length === 1 ? 'join' : 'joins'} on this page. {message}</div>
      {detail && <SheetGap join={detail} />}
      {joins.length > 1 && <label>Applied sheet detail <select aria-label="Applied sheet detail"
        value={sheetDetail && joins.some(j=>joinKey(j)===joinKey(sheetDetail)) ? joinKey(sheetDetail) : joinKey(joins[0])}
        onChange={event => setSheetDetail(joins.find(j=>joinKey(j)===event.currentTarget.value) ?? null)}>
        {joins.map((j,i)=><option key={joinKey(j)} value={joinKey(j)}>Join {i+1}</option>)}
      </select></label>}
      {preview && !current && <p>Source changed. Preview again.</p>}
      {current && (preview.result.limited ? <p role="status">This scope is too dense. Port a smaller region and preview again.</p>
        : <p role="status">{ready.length} ready; {rows.length - ready.length} held. {rows.length === 0 && 'No eligible gaps within the tolerance.'}</p>)}
      {!!rows.length && <table className="w-full text-left">
        <thead><tr><th>Apply</th><th>Sheet gap</th><th>Line tags</th><th>Review</th><th>Preview</th></tr></thead>
        <tbody>{rows.map((j, index) => {
          const key = joinKey(j);
          return <tr key={key} data-testid="nts-join-candidate">
            <td><input type="checkbox" aria-label={`Select join ${index + 1}`} disabled={j.reason !== 'ready'} checked={selected.has(key)}
              onChange={event => {
                const next = new Set(selected);
                if (event.target.checked) next.add(key); else next.delete(key);
                setSelected(next);
              }} /></td>
            <td>{j.gapMm.toFixed(3)} mm</td>
            <td>{annotationById.get(j.a.annotationId)?.data.branchName || 'Unspecified'} ↔ {annotationById.get(j.b.annotationId)?.data.branchName || 'Unspecified'}</td>
            <td>{j.reason}</td>
            <td><button type="button" className={button} onClick={() => { setSheetDetail(j); onHighlight(j); }}>Highlight {index + 1}</button></td>
          </tr>;
        })}</tbody>
      </table>}
    </section>
  );
}


function SheetGap({ join }: { join: NtsJoin }) {
  const { a, b } = join;
  const pad = 2;
  const view = [Math.min(a.x, b.x) - pad, Math.min(a.y, b.y) - pad,
    Math.abs(b.x - a.x) + 2 * pad, Math.abs(b.y - a.y) + 2 * pad].join(' ');
  return <figure className="my-1 flex items-center gap-2">
    <svg role="img" aria-label="NTS linked endpoints on the sheet" viewBox={view} className="h-12 w-32 rounded border text-purple-700 dark:text-purple-300">
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="currentColor" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
      <circle cx={a.x} cy={a.y} r={0.45} fill="currentColor" />
      <circle cx={b.x} cy={b.y} r={0.45} fill="currentColor" />
    </svg>
    <figcaption>Sheet detail only · no pipe geometry</figcaption>
  </figure>;
}
