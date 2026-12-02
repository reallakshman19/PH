import React from 'react';
import { Button } from '@/components/ui/Button';
import type { OcrRegion } from '@/core/ocr/ocrRegionModel';
import type { DividedTableDraft } from '@/core/ocr/structured/ocrStructuredDraft';
import type { TableDivider } from '@/core/ocr/structured/ocrTableDivider';
import { OcrStructuredDraftPreview } from './OcrStructuredDraftPreview';

export interface TableDividerSource {
  bytes: Uint8Array;
  width: number;
  height: number;
}

export function OcrTableDividerEditor({ source, region }: { source: TableDividerSource; region: OcrRegion }) {
  const { bytes, width, height } = source;
  const [open, setOpen] = React.useState(false);
  const [divider, setDivider] = React.useState<TableDivider>({ axis: 'y', fraction: .5 });
  const [result, setResult] = React.useState<DividedTableDraft | null>(null);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const running = React.useRef<AbortController | null>(null);
  const imageRef = React.useRef<SVGImageElement>(null);
  React.useEffect(() => {
    if (!open || typeof URL.createObjectURL !== 'function') return;
    const node = imageRef.current;
    const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: 'image/png' }));
    node?.setAttribute('href', url);
    return () => URL.revokeObjectURL(url);
  }, [bytes, open]);
  React.useEffect(() => () => running.current?.abort(), []);

  function stop() {
    running.current?.abort();
    running.current = null;
    setBusy(false);
  }
  function change(next: TableDivider) {
    stop();
    setDivider(next);
    setResult(null);
    setError('');
  }
  async function read() {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(true); setResult(null); setError('');
    try {
      const { readOcrDividedTable } = await import('@/core/ocr/structured/ocrStructuredDraftClient');
      const draft = await readOcrDividedTable(bytes, divider, controller.signal);
      if (controller.signal.aborted) return;
      if (draft) setResult(draft);
      else setError('Could not read the selected sections.');
    } catch {
      if (!controller.signal.aborted) setError('Could not finish reading the selected sections. Try a smaller crop.');
    } finally {
      if (running.current === controller) {
        running.current = null;
        setBusy(false);
      }
    }
  }
  const minPercent = Math.ceil(100 * (divider.axis === 'x' ? 90 / width : 65 / height));
  const maxPercent = 100 - minPercent;
  const canDivide = minPercent <= maxPercent
    && divider.fraction * 100 >= minPercent && divider.fraction * 100 <= maxPercent;
  const cut = Math.round(divider.fraction * (divider.axis === 'x' ? width : height));
  return <div className="my-2 space-y-2 rounded border border-slate-300 p-2 text-xs dark:border-slate-700">
    <Button type="button" size="sm" variant="secondary" aria-expanded={open}
      onClick={() => {
        if (open) { stop(); setResult(null); setError(''); }
        setOpen(!open);
      }}>{open ? 'Close manual divider' : 'Split with a manual divider'}</Button>
    {open ? <section aria-label="Manual table divider" className="space-y-2">
      <p>Place the line in a blank gap between complete tables. Each side must have its own printed borders.</p>
      <label className="mr-2">Divider direction <select value={divider.axis}
        onChange={event => change({ axis: event.currentTarget.value === 'x' ? 'x' : 'y', fraction: .5 })}
        className="rounded border bg-white p-1 dark:bg-slate-900">
        <option value="y">Horizontal</option><option value="x">Vertical</option>
      </select></label>
      <figure className="rounded border p-1">
        <figcaption>Source crop. Click the image or adjust Divider position.</figcaption>
        <svg role="img" aria-label="Original crop with manual table divider" viewBox={`0 0 ${width} ${height}`}
          className="mx-auto block max-h-80 max-w-full cursor-crosshair"
          onClick={event => {
            const matrix = event.currentTarget.getScreenCTM();
            if (!matrix) return;
            const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
            const fraction = divider.axis === 'x' ? point.x / width : point.y / height;
            if (Number.isFinite(fraction) && minPercent <= maxPercent) {
              change({ ...divider, fraction: Math.min(maxPercent, Math.max(minPercent, Math.round(fraction * 100))) / 100 });
            }
          }}>
          <image ref={imageRef} width={width} height={height} />
          <line x1={divider.axis === 'x' ? cut : 0} x2={divider.axis === 'x' ? cut : width}
            y1={divider.axis === 'y' ? cut : 0} y2={divider.axis === 'y' ? cut : height}
            stroke="#dc2626" strokeWidth={2} vectorEffect="non-scaling-stroke" data-testid="ocr-table-divider-line" />
        </svg>
      </figure>
      {minPercent <= maxPercent ? <label className="block">Divider position: {Math.round(divider.fraction * 100)}%
        <input className="block w-full" type="range" min={minPercent} max={maxPercent} step={1}
          value={Math.round(divider.fraction * 100)}
          onChange={event => change({ ...divider, fraction: Number(event.currentTarget.value) / 100 })} />
      </label> : <p>Choose a larger crop for this divider direction.</p>}
      <Button type="button" size="sm" disabled={!canDivide || busy} onClick={() => void read()}>
        {busy ? 'Reading sections…' : 'Read both sections'}
      </Button>
      {busy ? <Button type="button" size="sm" variant="secondary" onClick={stop}>Cancel section OCR</Button> : null}
      {error ? <p role="alert">{error}</p> : null}
      {result?.status === 'unsafe-divider' ? <p role="alert">Divider crosses printed ink or leaves too little room. Move it to a clear gap.</p> : null}
      {result?.status === 'sections' ? result.sections.map((section, index) => (
        <section key={index} aria-label={`Table section ${index + 1}`} className="rounded border p-2">
          <h4 className="font-medium">Section {index + 1}</h4>
          {section.rows ? <OcrStructuredDraftPreview
            draft={{ kind: 'table', width: result.width, height: result.height, rows: section.rows }}
            bytes={bytes} region={region} highlightBounds={section.source} hideDownload /> : (
            <p>No complete ruled grid verified in this section. No cells were inferred.</p>
          )}
        </section>
      )) : null}
    </section> : null}
  </div>;
}
