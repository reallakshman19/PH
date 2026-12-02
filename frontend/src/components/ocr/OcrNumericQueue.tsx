import React from 'react';
import { Button } from '@/components/ui/Button';
import { canonicalNumericRead } from '@/core/ocr/numeric/numericRead';
import {
  nextPendingNumericEntry,
  type NumericQueueDecision,
  type NumericQueueEntry,
} from '@/core/ocr/numeric/numericReviewQueue';
import { OcrNumericReviewPreview } from './OcrNumericReviewPreview';

interface Props {
  entries: readonly NumericQueueEntry[];
  onDecide: (entry: NumericQueueEntry, source: NumericQueueDecision['source'], value?: string) => boolean;
  onRemove: (entry: NumericQueueEntry) => void;
}

function ReviewField({ entry, onDecide, onNext, onRemove, canSkip }: {
  entry: NumericQueueEntry;
  onDecide: (source: NumericQueueDecision['source'], value?: string) => void;
  onNext: () => void;
  onRemove: () => void;
  canSkip: boolean;
}) {
  const [manual, setManual] = React.useState('');
  const tesseract = canonicalNumericRead(entry.review.tesseract);
  const alternative = entry.review.outcome === 'additional' && entry.review.alternative;
  const correctionValid = Boolean(canonicalNumericRead(manual));
  return (
    <div className="space-y-2">
      <p className="font-medium">Page {entry.anchor.pageIndex + 1} · queued area</p>
      <OcrNumericReviewPreview capture={entry} />
      <div className="flex flex-wrap gap-1">
        {tesseract ? <Button type="button" size="sm" variant="secondary" onClick={() => onDecide('tesseract')}>
          Confirm Tesseract and next
        </Button> : null}
        {alternative ? <Button type="button" size="sm" variant="secondary" onClick={() => onDecide('second-opinion')}>
          Confirm second opinion and next
        </Button> : null}
      </div>
      <label className="block">
        Corrected value and unit
        <input type="text" maxLength={80} value={manual} placeholder="e.g. −0.7 m"
          className="mt-1 w-full rounded border border-slate-300 bg-white p-1 dark:border-slate-700 dark:bg-slate-900"
          onChange={(event) => setManual(event.currentTarget.value)} />
      </label>
      <div className="flex flex-wrap gap-1">
        <Button type="button" size="sm" disabled={!correctionValid} onClick={() => onDecide('manual', manual)}>
          Record correction and next
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={!canSkip} onClick={onNext}>
          Skip for now
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onRemove}>Remove from queue</Button>
      </div>
      {manual && !correctionValid ? <p>Enter one signed or unsigned number and a supported unit.</p> : null}
    </div>
  );
}

export function OcrNumericQueue({ entries, onDecide, onRemove }: Props) {
  const [open, setOpen] = React.useState(false);
  const [activeKey, setActiveKey] = React.useState<string>();
  const pending = entries.filter((entry) => !entry.decision);
  const done = entries.filter((entry) => entry.decision);
  const current = pending.find((entry) => entry.anchor.key === activeKey) ?? pending[0];
  if (!entries.length) return null;
  return (
    <section aria-label="Numeric review queue"
      className="mb-2 space-y-2 rounded border border-slate-300 p-2 text-xs dark:border-slate-700">
      <p role="status" className="font-semibold">{pending.length} pending · {done.length} reviewed</p>
      <Button type="button" size="sm" variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide numeric review queue' : 'Open numeric review queue'}
      </Button>
      {open ? (
        <div className="space-y-2">
          <p className="text-slate-600 dark:text-slate-300">
            Decisions stay in this review queue. They are not saved to the PDF, project, or exports.
          </p>
          {current ? <ReviewField key={current.anchor.key} entry={current}
            canSkip={pending.length > 1}
            onNext={() => setActiveKey(nextPendingNumericEntry(entries, current.anchor.key)?.anchor.key)}
            onRemove={() => onRemove(current)}
            onDecide={(source, value) => {
              if (onDecide(current, source, value)) {
                setActiveKey(nextPendingNumericEntry(entries, current.anchor.key, true)?.anchor.key);
              }
            }} /> : <p>No pending numbers.</p>}
          {done.length ? (
            <details>
              <summary>Reviewed values ({done.length})</summary>
              <ul className="space-y-1">
                {done.map((entry) => (
                  <li key={entry.anchor.key} className="flex flex-wrap items-center gap-2">
                    <span>Page {entry.anchor.pageIndex + 1}: {entry.decision?.value}</span>
                    <Button type="button" size="sm" variant="ghost"
                      aria-label={`Remove reviewed value ${entry.decision?.value}`}
                      onClick={() => onRemove(entry)}>Remove</Button>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
