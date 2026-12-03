import { useRef, useState } from 'react';
import {
  applyMeasuredJoins, MAX_MODEL_FILE_BYTES, MAX_MODEL_GAP_MM, parseMeasuredJoinSource, previewMeasuredJoins,
  validModelLimit, type MeasuredJoinSource, type ModelJoinCandidate, type RecordedModelJoin,
} from '@/core/pipe-join/measuredJoin';

const example: MeasuredJoinSource = {
  schema: 'pdfhub-measured-joins-v1', basis: 'model-xyz', units: 'mm',
  coordinateFrame: 'example-frame', modelRevision: 'example-r1',
  runs: [
    { id: 'RUN-A', line: 'L-01', boreMm: 100, ends: ['protected', 'open'], points: [[0, 0, 100], [100, 0, 100]] },
    { id: 'RUN-B', line: 'L-01', boreMm: 100, ends: ['open', 'protected'], points: [[125, 0, 100], [225, 0, 100]] },
  ],
  protectedPoints: [],
};

function downloadJson(name: string, content: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2) + '\n'], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

type Imported = { model: MeasuredJoinSource; sha256: string };
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Could not complete measured join.';
const button = 'rounded border px-2 py-1 disabled:opacity-40';

export function MeasuredJoinPanel() {
  const [source, setSource] = useState<Imported | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [limit, setLimit] = useState(String(MAX_MODEL_GAP_MM));
  const [preview, setPreview] = useState<ReturnType<typeof previewMeasuredJoins> | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [batches, setBatches] = useState<readonly (readonly RecordedModelJoin[])[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const applied = batches.at(-1) ?? [];
  const ready = preview?.candidates.filter(c => c.reason === 'ready') ?? [];

  function clearPreview() {
    setPreview(null);
    setChecked(new Set());
  }

  async function loadSource(file: File) {
    const load = ++request.current;
    setSource(null);
    setConfirmed(false);
    setBatches([]);
    setError('');
    clearPreview();
    setLoading(true);
    try {
      if (file.size > MAX_MODEL_FILE_BYTES) throw new Error('Model file exceeds 2 MiB. Supply a smaller complete review region.');
      const bytes = await file.arrayBuffer();
      let raw: unknown;
      try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
      catch { throw new Error('The selected file is not valid UTF-8 JSON. Download the example for the model format.'); }
      const model = parseMeasuredJoinSource(raw);
      const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        n => n.toString(16).padStart(2, '0')).join('');
      if (load === request.current) setSource({ model, sha256 });
    } catch (err) {
      if (load === request.current) setError(errorText(err));
    } finally {
      if (load === request.current) setLoading(false);
    }
  }

  function record() {
    if (!source || !confirmed || !preview) return;
    try {
      const next = applyMeasuredJoins(source.model, Number(limit), applied, checked);
      setBatches([...batches, next]);
      clearPreview();
      setError('');
    } catch (err) { setError(errorText(err)); }
  }

  function receipt() {
    if (!source || !confirmed || !applied.length) return;
    downloadJson('measured-join-review.json', {
      schema: 'pdfhub-measured-join-review-v1', basis: 'model-xyz', units: 'mm',
      sourceSha256: source.sha256, coordinateFrame: source.model.coordinateFrame,
      modelRevision: source.model.modelRevision, reviewOnly: true, joins: applied,
    });
  }

  return (
    <section aria-label="Measured Auto Join" className="max-h-[55%] shrink-0 overflow-auto border-b bg-white p-2 text-xs text-slate-800 dark:bg-slate-900 dark:text-slate-100">
      <div className="font-semibold">Measured Auto Join · model XYZ</div>
      <p>Import a model-space JSON with real XYZ in mm. Values estimated from the PDF or display are not used. Reviewed connections do not move ports or modify the model, PDF or project ZIP.</p>
      <div className="flex flex-wrap items-center gap-2 py-1">
        <label>Model XYZ JSON <input type="file" accept=".json,application/json" disabled={applied.length > 0}
          aria-label="Model XYZ JSON" onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void loadSource(file);
          }} /></label>
        <button type="button" className={button} onClick={() => downloadJson('measured-join-example.json', example)}>Download example format</button>
      </div>
      {loading && <p role="status">Reading model coordinates…</p>}
      {error && <p role="alert">{error}</p>}
      {source && <>
        <p>Frame: {source.model.coordinateFrame} · Revision: {source.model.modelRevision} · {source.model.runs.length} runs</p>
        <label className="block">
          <input type="checkbox" checked={confirmed} disabled={applied.length > 0}
            onChange={event => { setConfirmed(event.target.checked); clearPreview(); }} /> I checked that these are actual model coordinates in one mm frame, and the file includes nearby runs and protected geometry.
        </label>
        <div className="flex flex-wrap items-center gap-2 py-1">
          <label>Model tolerance (mm) <input type="number" min="0.01" max={MAX_MODEL_GAP_MM} step="any" className="w-20 rounded border px-1"
            aria-label="Model tolerance in millimetres" value={limit} onChange={event => { setLimit(event.target.value); clearPreview(); setError(''); }} /></label>
          <button type="button" className={button} disabled={!confirmed || !validModelLimit(Number(limit))}
            onClick={() => {
              clearPreview(); setError('');
              setPreview(previewMeasuredJoins(source.model, Number(limit), applied));
            }}>Preview measured joins</button>
          <button type="button" className={button} disabled={!ready.length}
            onClick={() => setChecked(new Set(ready.map(row => row.id)))}>Select ready</button>
          <button type="button" className={button} disabled={!checked.size} onClick={record}>Record checked joins</button>
          <button type="button" className={button} disabled={!batches.length}
            onClick={() => { setBatches(batches.slice(0, -1)); clearPreview(); setError(''); }}>Undo measured batch</button>
          <button type="button" className={button} disabled={!applied.length} onClick={receipt}>Download join review</button>
        </div>
        <p role="status">{applied.length} measured joins recorded. {applied.length > 0 && 'Download the review to keep it before leaving Canvas.'}</p>
        {preview && <p role="status">{preview.limited ? 'Review scope is too dense. Use a smaller complete region.'
          : `${ready.length} ready; ${preview.candidates.length - ready.length} held. ${preview.candidates.length === 0 ? 'No eligible gaps within this 3D tolerance.' : ''}`}</p>}
        {!!preview?.candidates.length && <table className="w-full text-left">
          <thead><tr><th>Record</th><th>Model endpoints</th><th>3D gap (mm)</th><th>Review</th></tr></thead>
          <tbody>{preview.candidates.map((row, index) => <tr key={row.id}>
            <td><input type="checkbox" aria-label={`Select measured join ${index + 1}`} checked={checked.has(row.id)} disabled={row.reason !== 'ready'}
              onChange={event => {
                const next = new Set(checked);
                if (event.target.checked) next.add(row.id); else next.delete(row.id);
                setChecked(next);
              }} /></td>
            <td><Pair row={row} /></td><td>{row.gapMm.toFixed(6)}</td><td>{row.reason}</td>
          </tr>)}</tbody>
        </table>}
      </>}
    </section>
  );
}

function Pair({ row }: { row: ModelJoinCandidate }) {
  return <>{[row.a, row.b].map((end, index) => <div key={index}>{end.runId} {end.end}: [{end.xyzMm.join(', ')}] · {end.line} · bore {end.boreMm}</div>)}</>;
}
