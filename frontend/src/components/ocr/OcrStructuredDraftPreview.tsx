import React from 'react';
import { Button } from '@/components/ui/Button';
import type { StructuredDraft } from '@/core/ocr/structured/ocrStructuredDraft';
import type { OcrRegion } from '@/core/ocr/ocrRegionModel';
import type { DraftRect } from '@/core/ocr/structured/ocrStructuredGeometry';

export function OcrStructuredDraftPreview({ draft, bytes, region }: { draft: StructuredDraft; bytes: Uint8Array; region: OcrRegion }) {
  const pageNumber = region.pageIndex + 1;
  const imageRef = React.useRef<SVGImageElement>(null);
  const [active, setActive] = React.useState<DraftRect>();
  React.useEffect(() => {
    const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: 'image/png' }));
    const element = imageRef.current;
    element?.setAttribute('href', url);
    return () => {
      element?.removeAttribute('href');
      URL.revokeObjectURL(url);
    };
  }, [bytes]);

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
      {draft.kind === 'questions' ? <p>Choose a label to locate it in the scan. The OCR text is a snippet, not a complete transcription.</p> : null}
      <figure className="rounded border bg-slate-50 p-1 dark:bg-slate-950">
          <figcaption className="mb-1">Original selected crop</figcaption>
          <svg role="img" aria-label="Original selected crop with field highlight" viewBox={`0 0 ${draft.width} ${draft.height}`}
            className="mx-auto block max-h-52 max-w-full">
            <image ref={imageRef} width={draft.width} height={draft.height} />
            {active ? <rect x={active.x} y={active.y} width={active.width} height={active.height}
              fill="#38bdf833" stroke="#0369a1" strokeWidth={Math.max(2, draft.width * .003)} /> : null}
          </svg>
      </figure>
      {draft.kind === 'table' ? (
        <div className="max-h-56 overflow-auto">
          <table className="w-full border-collapse text-left" aria-label="Unverified table cell draft">
            <tbody>{draft.rows.map((row, r) => (
              <tr key={r}>{row.map((cell, c) => (
                <td key={c} className="border p-1 align-top dark:border-slate-700">
                  <button type="button" className="min-w-12 text-left underline decoration-dotted" onClick={() => setActive(cell.box)}
                    aria-label={`Row ${r + 1}, column ${c + 1}: ${cell.text || 'Unresolved'}`}>{cell.text || 'Unresolved'}</button>
                </td>
              ))}</tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <ol className="max-h-64 space-y-1 overflow-auto" aria-label="Unverified question and choice links">
          {draft.questions.map(q => (
            <li key={q.number} className="rounded border p-1 dark:border-slate-700">
              <button type="button" className="font-medium underline decoration-dotted" onClick={() => setActive(q.anchor)}>Question {q.number}</button>
              {q.options ? (
                <ul className="pl-2">{q.options.map(o => (
                  <li key={o.label}><button type="button" className="text-left underline decoration-dotted" onClick={() => setActive(o.labelBox)}>
                    ({o.label}) {o.text || 'Read from source'}
                  </button></li>
                ))}</ul>
              ) : <p>Choices unresolved. No options were attached.</p>}
            </li>
          ))}
        </ol>
      )}
      <Button type="button" size="sm" variant="secondary" onClick={save} data-testid="ocr-structure-download">Download review draft</Button>
    </div>
  );
}
