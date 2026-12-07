import React, { useState } from 'react';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { parsePageRangeString } from '@/core/pages/pageRangeParser';
import type { MacroStep } from '@/core/macro/types';

export interface WorkflowDonor { name: string; bytes: Uint8Array; pageCount: number }
type DonorStep = Extract<MacroStep, { op: 'merge_files' | 'insert_pdf' | 'replace_page' }>;
interface Props {
  step: DonorStep;
  donors: Record<string, WorkflowDonor>;
  onBind: (items: Record<string, WorkflowDonor>) => void;
  onChange: (patch: Partial<MacroStep>) => void;
}

/** Configuration only: file selection never mutates the active PDF. */
export function WorkflowDonorEditor({ step, donors, onBind, onChange }: Props) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const ids = step.op === 'merge_files' ? step.donorFileIds : [step.donorFileId];
  async function choose(existingId?: string) {
    setBusy(true);
    setMessage('');
    try {
      const files = await FileAdapter.pickPdfFileSources(step.op === 'merge_files' && !existingId);
      const next: Record<string, WorkflowDonor> = {};
      const added: string[] = [];
      const warnings: string[] = [];
      for (const { file } of files) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const pageCount = await PdfEditAdapter.countPages(bytes);
          let id = existingId || file.name;
          if (!existingId && (donors[id] || next[id])) id = file.name + ' (' + crypto.randomUUID().slice(0, 8) + ')';
          next[id] = { name: file.name, bytes, pageCount };
          added.push(id);
        } catch (error) {
          warnings.push(file.name + ': ' + String(error));
        }
      }
      if (added.length) {
        onBind(next);
        if (!existingId) {
          if (step.op === 'merge_files') onChange({ donorFileIds: [...ids.filter(id => id !== 'donor' || donors[id]), ...added] });
          else onChange({ donorFileId: added[0] });
        }
      }
      setMessage(warnings.join('; '));
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) setMessage(String(error));
    } finally { setBusy(false); }
  }
  function reorder(index: number, offset: number) {
    const next = [...ids];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange({ donorFileIds: next });
  }
  return <div className="space-y-2 text-sm" aria-label="PDF source configuration">
    <button type="button" className="macro-builder-btn" disabled={busy} onClick={() => void choose()}>
      {step.op === 'merge_files' ? 'Add PDFs' : 'Choose PDF'}
    </button>
    <p className="text-xs">Sources are held for this builder session. Rebind named sources after reopening a saved workflow. Unavailable sources are reported when Run is selected.</p>
    <table className="w-full text-xs">
      <thead><tr><th>Source PDF</th><th>Pages</th><th>Actions</th></tr></thead>
      <tbody>{ids.map((id, index) => {
        const donor = donors[id];
        const range = step.op === 'merge_files' ? step.donorPageRanges?.[id] ?? 'all' : step.op === 'insert_pdf' ? step.donorPageRange ?? 'all' : String(step.donorPage);
        const invalid = donor && !parsePageRangeString(range, donor.pageCount).valid;
        return <tr key={id + ':' + index}>
          <td>{donor?.name ?? (id === 'donor' ? 'Choose source PDF' : id)}<div>{donor ? donor.pageCount + ' pages' : 'Not bound'}</div></td>
          <td><input aria-label={'Source pages ' + (index + 1)} className="w-full border rounded px-1" type={step.op === 'replace_page' ? 'number' : 'text'} min={1} max={donor?.pageCount} value={range} onChange={e => {
            const value = e.currentTarget.value;
            if (step.op === 'merge_files') onChange({ donorPageRanges: { ...step.donorPageRanges, [id]: value } });
            else if (step.op === 'insert_pdf') onChange({ donorPageRange: value });
            else onChange({ donorPage: Number(value) });
          }}/>{invalid && <span className="text-amber-700">Check page range</span>}</td>
          <td><button type="button" disabled={busy} className="macro-builder-btn" onClick={() => void choose(id)}>{donor ? 'Change' : 'Bind'}</button>
            {step.op === 'merge_files' && <div>
              <button type="button" aria-label={'Move source ' + (index+1) + ' up'} disabled={index === 0 || busy} onClick={() => reorder(index,-1)}>↑</button>{' '}
              <button type="button" aria-label={'Move source ' + (index+1) + ' down'} disabled={index === ids.length-1 || busy} onClick={() => reorder(index,1)}>↓</button>{' '}
              <button type="button" aria-label={'Remove source ' + (index+1)} disabled={busy} onClick={() => onChange({ donorFileIds: ids.length === 1 ? ['donor'] : ids.filter((_,i) => i !== index) })}>Remove</button>
            </div>}
          </td>
        </tr>;
      })}</tbody>
    </table>
    {step.op === 'insert_pdf' && <label className="block">Insert before page (1 = beginning; page count + 1 = end)<input type="number" min={1} aria-label="Insert before page" className="w-full border rounded" value={step.atIndex + 1} onChange={e => onChange({ atIndex: Math.max(0, Number(e.currentTarget.value) - 1) })}/></label>}
    {step.op === 'replace_page' && <label className="block">Target page<input type="number" min={1} aria-label="Target Page" className="w-full border rounded" value={step.targetPage} onChange={e => onChange({ targetPage: Number(e.currentTarget.value) })}/></label>}
    {message && <p role="status" className="text-amber-700">{message}</p>}
  </div>;
}
