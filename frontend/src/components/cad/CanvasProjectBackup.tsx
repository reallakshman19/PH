import { useMemo } from 'react';
import { sameCadPathEdit, useCadProjectEdits } from '@/core/cad-modeling/cadProjectEditsStore';
import { countProjectZipChanges, type ProjectZipCoverage } from '@/core/cad-modeling/projectZipCoverage';
import { useSchematicProject } from '@/core/schematic/schematicProjectStore';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';

function backupLine<T>(
  label: string, changed: number, total: number,
  coverage: ProjectZipCoverage<T> | null, earlierRevision: boolean, unit: 'change' | 'page changed',
) {
  if (earlierRevision) return {
    warning: true,
    message: `${label} belong to an earlier PDF revision and won't be included in a ZIP of this revision.`,
  };
  if (changed) {
    const count = unit === 'change' ? `${changed} ${changed === 1 ? 'change' : 'changes'}`
      : `${changed} ${changed === 1 ? 'page' : 'pages'} changed`;
    return { warning: true, message: `${label}: ${count} to back up.` };
  }
  if (!total && !coverage) return null;
  return {
    warning: false,
    message: coverage?.kind === 'opened' ? `${label}: match the opened project ZIP.`
      : `${label}: match the ZIP last sent to your browser. Check Downloads before closing.`,
  };
}

export function CanvasProjectBackup({ onOpenSaveProject }: { onOpenSaveProject?: () => void }) {
  const generation = useSessionStore(getDocumentSessionGeneration);
  const source = useSessionStore(state => state.workingBytes ?? state.originalBytes);
  const cad = useCadProjectEdits();
  const schematic = useSchematicProject();
  const cadChanges = useMemo(() => countProjectZipChanges(
    cad.edits, cad.zipCoverage, edit => edit.pathId, sameCadPathEdit,
  ), [cad.edits, cad.zipCoverage]);
  const schematicChanges = useMemo(() => countProjectZipChanges(
    schematic.pages, schematic.zipCoverage, page => page.pageNumber,
    (a, b) => a.graph === b.graph && a.pageWidth === b.pageWidth && a.pageHeight === b.pageHeight,
  ), [schematic.pages, schematic.zipCoverage]);
  const lines = [
    cad.generation === generation ? backupLine('CAD path edits', cadChanges, cad.edits.length, cad.zipCoverage,
      cad.edits.length > 0 && cad.source !== source, 'change') : null,
    schematic.generation === generation ? backupLine('Schematic edits', schematicChanges,
      schematic.pages.length, schematic.zipCoverage, schematic.pages.length > 0 && schematic.bytes !== source,
      'page changed') : null,
  ].filter(line => line !== null);
  if (!lines.length) return null;
  const hasChanges = lines.some(line => line.warning);
  return (
    <section aria-label="Canvas project backup" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
      <div role="status" className="min-w-0">
        <div className={hasChanges ? 'font-semibold text-amber-800 dark:text-amber-300' : 'font-semibold'}>Canvas project backup</div>
        {lines.map(({message}) => <div key={message}>{message}</div>)}
        <div>To restore a ZIP: Write → More → Open Project. PDF Save doesn't include these edits.</div>
      </div>
      {onOpenSaveProject && <button type="button" className="rounded border px-2 py-1" onClick={onOpenSaveProject}>
        Go to Save Project
      </button>}
    </section>
  );
}
