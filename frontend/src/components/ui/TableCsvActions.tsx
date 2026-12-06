import { useState } from 'react';
import { downloadBlob } from '@/core/document/download';
import { formatTableCsv, suggestCsvUnitHeader, tableCsvFilename } from '@/core/writer-v2/table-pro/tableCsv';

type Snapshot = { rows: readonly (readonly (string | undefined)[])[]; notice?: string };
const button = 'rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-100 focus-visible:outline focus-visible:outline-blue-500 dark:border-slate-600 dark:hover:bg-slate-800';

export function TableCsvActions({ name, getSnapshot }: {
  name: string;
  getSnapshot: () => Snapshot | undefined | Promise<Snapshot | undefined>;
}) {
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<{ original: string; header?: string[] }>();

  const act = async (mode: 'exact' | 'preview' | 'folded') => {
    try {
      const candidate = getSnapshot();
      const snapshot = candidate instanceof Promise ? await candidate : candidate;
      if (!snapshot?.rows.length) { setNotice('No current table to export.'); return; }
      const exact = formatTableCsv(snapshot.rows);
      if (mode === 'preview') {
        setPreview({ original: exact, header: suggestCsvUnitHeader(snapshot.rows) });
        setNotice('');
        return;
      }
      if (mode === 'folded' && (!preview?.header || preview.original !== exact)) {
        setNotice('The table changed. Preview the header again.');
        setPreview(undefined);
        return;
      }
      const csv = mode === 'folded' && preview?.header
        ? formatTableCsv([preview.header, ...snapshot.rows.slice(2)])
        : exact;
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), tableCsvFilename(name + (mode === 'folded' ? '-header' : '')));
      setNotice(snapshot.notice ?? '');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'CSV export did not finish.');
    }
  };

  return <div className="my-2 min-w-0 space-y-1 text-xs">
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} onClick={() => act('exact')}>Download CSV</button>
      <button type="button" className={button} onClick={() => act('preview')}>Preview header cleanup</button>
    </div>
    {preview && <div className="space-y-1 rounded border p-2">
      {preview.header ? <>
        <p className="break-words">Suggested CSV header: {preview.header.join(' · ')}</p>
        <p>Moves the unit row into column names in this download only.</p>
        <button type="button" className={button} onClick={() => act('folded')}>Download CSV with suggested header</button>
      </> : <p>No separate unit row identified. Download CSV keeps the original rows.</p>}
      <button type="button" className={button} onClick={() => setPreview(undefined)}>Close header preview</button>
    </div>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}
