import { WorkflowPagePicker } from './WorkflowPagePicker';
import { useSessionStore } from '@/core/session/store';
import React, { useEffect, useState } from 'react';
import { assetKey, loadWorkflowAsset, persistWorkflowAsset, workflowResourceLabel } from '@/core/macro/resources/workflowAssets';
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
  const activeBytes = useSessionStore(state=>state.workingBytes);
  const activeCount = useSessionStore(state=>state.pageCount);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [remember, setRemember] = useState(false);
  const ids = step.op === 'merge_files' ? step.donorFileIds : [step.donorFileId];
  const [savedMetadata, setSavedMetadata] = useState<Record<string, { pageCount?: number }>>({});
  const signature = JSON.stringify(ids);
  useEffect(() => {
    let live = true;
    const refs = JSON.parse(signature) as string[];
    void Promise.all(refs.filter(id => assetKey(id)).map(async id => {
      try {
        const asset = await loadWorkflowAsset(id);
        if (asset && live) setSavedMetadata(previous => ({ ...previous, [id]: { pageCount: asset.pageCount } }));
      } catch { /* Run reports unavailable assets; rebinding remains available. */ }
    }));
    return () => { live = false; };
  }, [signature]);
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
          let id = existingId && !assetKey(existingId) ? existingId : file.name;
          if (!existingId || assetKey(existingId)) {
            if (donors[id] || next[id] || ids.includes(id)) id = file.name + ' (' + crypto.randomUUID().slice(0, 8) + ')';
          }
          if (remember) {
            try { id = await persistWorkflowAsset({ name: file.name, kind: 'pdf', bytes, pageCount }); }
            catch (error) { warnings.push(file.name + ': could not retain in browser storage; usable for this session. ' + String(error)); }
          }
          next[id] = { name: file.name, bytes, pageCount };
          added.push(id);
        } catch (error) {
          warnings.push(file.name + ': ' + String(error));
        }
      }
      if (added.length) {
        onBind(next);
        if (step.op === 'merge_files') {
          if (existingId) {
            const ranges = { ...step.donorPageRanges };
            if (existingId !== added[0]) {
              if (ranges[existingId] !== undefined) ranges[added[0]] = ranges[existingId];
              delete ranges[existingId];
            }
            onChange({ donorFileIds: ids.map(id => id === existingId ? added[0] : id), donorPageRanges: ranges });
          } else onChange({ donorFileIds: [...ids.filter(id => id !== 'donor' || donors[id]), ...added] });
        } else onChange({ donorFileId: added[0] });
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
    <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={remember} onChange={e => setRemember(e.currentTarget.checked)}/> Keep selected PDFs in browser storage for saved workflows</label>
    <p className="text-xs">Session sources can be rebound after reopening. Saved sources are loaded automatically for Run, Batch and Generate Document on this browser. Exported JSON references do not embed files.</p>
    <table className="w-full text-xs">
      <thead><tr><th>Source PDF</th><th>Pages</th><th>Actions</th></tr></thead>
      <tbody>{ids.map((id, index) => {
        const donor = donors[id];
        const range = step.op === 'merge_files' ? step.donorPageRanges?.[id] ?? 'all' : step.op === 'insert_pdf' ? step.donorPageRange ?? 'all' : String(step.donorPage);
        const count = donor?.pageCount ?? savedMetadata[id]?.pageCount;
        const parsed = count !== undefined ? parsePageRangeString(range,count) : undefined;
        const invalid = parsed && !parsed.valid;
        const setRange = (value:string) => {
          if(step.op==='merge_files')onChange({donorPageRanges:{...step.donorPageRanges,[id]:value}});
          else if(step.op==='insert_pdf')onChange({donorPageRange:value});
          else onChange({donorPage:Number(value)});
        };
        return <tr key={id + ':' + index}>
          <td>{donor?.name ?? (id === 'donor' ? 'Choose source PDF' : workflowResourceLabel(id))}<div>{count !== undefined ? count + ' pages' : 'Not bound'}{assetKey(id) && (donor || savedMetadata[id]) ? ' · Saved' : ''}</div></td>
          <td><input aria-label={'Source pages ' + (index + 1)} className="w-full border rounded px-1" type={step.op === 'replace_page' ? 'number' : 'text'} min={1} max={count} value={range} onChange={e => {
            const value = e.currentTarget.value;
            if (step.op === 'merge_files') onChange({ donorPageRanges: { ...step.donorPageRanges, [id]: value } });
            else if (step.op === 'insert_pdf') onChange({ donorPageRange: value });
            else onChange({ donorPage: Number(value) });
          }}/>{invalid && <span className="text-amber-700">Check page range</span>}
          {count!==undefined&&count>0&&<WorkflowPagePicker bytes={donor?.bytes} resourceId={id} count={count} pages={(parsed?.pageIndices??[]).map(p=>p+1)} single={step.op==='replace_page'} onChange={pages=>setRange(pages.join(', '))}/>}</td>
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
    {activeBytes&&activeCount>0&&step.op==='replace_page'&&<WorkflowPagePicker label="Choose destination page" bytes={activeBytes} count={activeCount} pages={[step.targetPage]} single onChange={pages=>onChange({targetPage:pages[0]})}/>}
    {activeBytes&&activeCount>0&&step.op==='insert_pdf'&&<WorkflowPagePicker label="Choose page to insert before" bytes={activeBytes} count={activeCount} pages={[step.atIndex+1]} single onChange={pages=>onChange({atIndex:pages[0]-1})}/>}
    {message && <p role="status" className="text-amber-700">{message}</p>}
  </div>;
}
