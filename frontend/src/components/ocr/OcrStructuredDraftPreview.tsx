import React from 'react';
import { Button } from '@/components/ui/Button';
import type { StructuredDraft, StructuredField } from '@/core/ocr/structured/ocrStructuredDraft';
import type { OcrRegion } from '@/core/ocr/ocrRegionModel';
import type { DraftRect } from '@/core/ocr/structured/ocrStructuredGeometry';

function fieldStatus(field: StructuredField) {
  switch (field.evidence?.outcome) {
    case 'agreement': return 'Two reads agree (unverified)';
    case 'different': return 'Reads disagree';
    case 'single': return 'Only one read';
    case 'punctuation-review': return 'Possible missed punctuation';
    default: return 'Unresolved';
  }
}

export function OcrStructuredDraftPreview({ draft, bytes, region, highlightBounds, hideDownload }: { draft: StructuredDraft; bytes: Uint8Array; region: OcrRegion; highlightBounds?: DraftRect; hideDownload?: boolean }) {
  const pageNumber = region.pageIndex + 1;
  const imageRef = React.useRef<SVGImageElement>(null);
  const detailRef = React.useRef<SVGImageElement>(null);
  const originalUrl = React.useRef<string | null>(null);
  const [selected, setSelected] = React.useState<StructuredField>();
  const [active, setActive] = React.useState<DraftRect>();
  React.useEffect(() => {
    const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: 'image/png' }));
    originalUrl.current = url;
    const element = imageRef.current;
    element?.setAttribute('href', url);
    return () => {
      originalUrl.current = null;
      element?.removeAttribute('href');
      URL.revokeObjectURL(url);
    };
  }, [bytes]);

  React.useEffect(() => {
    const node = detailRef.current;
    if (selected && originalUrl.current) node?.setAttribute('href', originalUrl.current);
  }, [selected, bytes]);
  const showField = (field: StructuredField, highlight = field.box) => {
    setActive(highlight);
    setSelected(field);
  };
  const save = () => {
    const { kind, width, height } = draft;
    const records = kind === 'table'
      ? { rows: draft.rows.map(row => row.map(cell => ({ ...cell, status: cell.text ? 'unverified' : 'unresolved' }))) }
      : { questions: draft.questions.map(q => ({ ...q, status: q.options ? 'unverified' : 'options-unresolved' })) };
    const blob = new Blob([JSON.stringify({ version: 1, kind, pageNumber, coordinateSpace: 'source-crop-pixels-top-left',
      width, height, sourceRegionPdf: region.bbox, documentFingerprint: region.documentFingerprint,
      certainty: 'review-required', ...records }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'ocr-' + kind + '-draft-page-' + pageNumber + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="my-2 space-y-2 rounded border border-slate-300 p-2 text-xs dark:border-slate-700" data-testid="ocr-structured-draft">
      <p className="font-medium">Review draft against the source. Recognition can change numbers and symbols.</p>
      <p>Choose a field to compare both reads with the scan. Agreement does not verify formulas or values.</p>
      <figure className="rounded border bg-slate-50 p-1 dark:bg-slate-950">
          <figcaption className="mb-1">Original selected crop</figcaption>
          <svg role="img" aria-label="Original selected crop with field highlight" viewBox={`0 0 ${draft.width} ${draft.height}`}
            className="mx-auto block max-h-52 max-w-full">
            <image ref={imageRef} width={draft.width} height={draft.height} />
            {highlightBounds ? <rect x={highlightBounds.x} y={highlightBounds.y} width={highlightBounds.width}
              height={highlightBounds.height} fill="none" stroke="#64748b" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" /> : null}
            {active ? <rect x={active.x} y={active.y} width={active.width} height={active.height}
              fill="#38bdf833" stroke="#0369a1" strokeWidth={Math.max(2, draft.width * .003)} /> : null}
          </svg>
      </figure>
      {selected ? (
        <section className="space-y-1 rounded border p-2 dark:border-slate-700" data-testid="ocr-field-evidence">
          <p className="font-medium">{fieldStatus(selected)}</p>
          <svg role="img" aria-label="Exact source field" viewBox={`${selected.box.x} ${selected.box.y} ${selected.box.width} ${selected.box.height}`}
            className="block max-h-36 max-w-full bg-white">
            <image ref={detailRef} width={draft.width} height={draft.height} />
          </svg>
          <dl>
            <dt className="font-medium">Original crop read</dt><dd className="break-words">{selected.evidence?.original?.text ?? 'No reliable text'}</dd>
            <dt className="font-medium">Cleaned crop read</dt><dd className="break-words">{selected.evidence?.cleaned?.text ?? 'No reliable text'}</dd>
          </dl>
        </section>
      ) : null}
      {draft.kind === 'table' ? (
        <div className="max-h-56 overflow-auto">
          <table className="w-full border-collapse text-left" aria-label="Unverified table cell draft">
            <tbody>{draft.rows.map((row, r) => (
              <tr key={r}>{row.map((cell, c) => (
                <td key={c} className="border p-1 align-top dark:border-slate-700">
                  <button type="button" className="min-w-12 text-left underline decoration-dotted" onClick={() => showField(cell)}
                    aria-label={`Row ${r + 1}, column ${c + 1}: ${cell.text || fieldStatus(cell)}`}>{cell.text || fieldStatus(cell)}</button>
                </td>
              ))}</tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <ol className="max-h-64 space-y-1 overflow-auto" aria-label="Unverified question and choice links">
          {draft.questions.map(q => (
            <li key={q.number} className="rounded border p-1 dark:border-slate-700">
              <button type="button" className="font-medium underline decoration-dotted" onClick={() => { setActive(q.anchor); setSelected(undefined); }}>Question {q.number}</button>
              {q.options ? (
                <ul className="pl-2">{q.options.map(o => (
                  <li key={o.label}><button type="button" className="text-left underline decoration-dotted" onClick={() => showField(o, o.labelBox)}>
                    ({o.label}) {o.text || fieldStatus(o)}
                  </button></li>
                ))}</ul>
              ) : <p>Choices unresolved. No options were attached.</p>}
            </li>
          ))}
        </ol>
      )}
      {hideDownload ? null : <Button type="button" size="sm" variant="secondary" onClick={save} data-testid="ocr-structure-download">Download review draft</Button>}
    </div>
  );
}
