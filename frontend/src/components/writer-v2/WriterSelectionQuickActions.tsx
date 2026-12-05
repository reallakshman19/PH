import React from 'react';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { useSessionStore } from '@/core/session/store';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import {
  copySelectedWriterElementsToClipboard,
  pasteWriterClipboardElements,
} from '@/core/writer-v2/writerClipboardActions';
import {
  alignSelectedWriterElements,
  bringSelectedWriterElementToFront,
  deleteSelectedWriterElements,
  distributeSelectedWriterElements,
  duplicateSelectedWriterElements,
  hideSelectedWriterElements,
  sendSelectedWriterElementToBack,
  toggleLockSelectedWriterElements,
  type WriterAlignMode,
  type WriterDistributeMode,
  type WriterSelectionActionResult,
} from '@/core/writer-v2/writerSelectionActions';
import { useMatchProperties } from '@/core/annotations/matchPropertiesController';
import { loadAnnotationToolPreferences, saveAppearancePreset, useAppearancePreferences } from '@/core/annotations/toolPreferences';
import { captureWriterAppearance } from '@/core/writer-v2/writerAppearance';
import { applyWriterAppearance, copyWriterAppearance, selectSimilarWriterAppearance, writerAppearanceSource } from '@/core/writer-v2/writerAppearanceActions';
import { WriterGeometryQuickPanel } from './WriterGeometryQuickPanel';

export const WriterSelectionQuickActions: React.FC = () => {
  const selectedIds = useWriterV2Store((state) => state.selectedIds);
  const elements = useWriterV2Store((state) => state.elements);
  const completeSaveOperation = useSessionStore((state) => state.completeSaveOperation);
  const failSaveOperation = useSessionStore((state) => state.failSaveOperation);
  const selectedCount = selectedIds.length;
  const clipboard=useMatchProperties(s=>s.clipboard);
  const presets=useAppearancePreferences(s=>s.presets);
  const [presetId,setPresetId]=React.useState('');
  const [presetName,setPresetName]=React.useState('');
  const [similarScope,setSimilarScope]=React.useState<'page'|'document'|'selection'>('page');
  const [appearanceNotice,setAppearanceNotice]=React.useState('');
  React.useEffect(()=>{void loadAnnotationToolPreferences();},[]);
  const editableCount = React.useMemo(() => {
    const ids = new Set(selectedIds);
    return elements.filter((element) => ids.has(element.id) && !element.locked && !element.hidden).length;
  }, [elements, selectedIds]);

  if (selectedCount === 0) {
    return null;
  }

  const run = async (
    result:
      | WriterSelectionActionResult
      | Promise<WriterSelectionActionResult>,
  ) => {
    const resolved = await result;

    if (resolved.changed) {
      completeSaveOperation(
        resolved.message,
      );
    } else {
      failSaveOperation(
        resolved.message,
      );
    }
  };

  const align = (
    mode: WriterAlignMode,
  ) => {
    void run(
      alignSelectedWriterElements(mode),
    );
  };
  const distribute = (
    mode: WriterDistributeMode,
  ) => {
    void run(
      distributeSelectedWriterElements(
        mode,
      ),
    );
  };

  return (
    <div
      aria-label="Writer selection quick actions"
      data-testid="writer-selection-quick-actions"
      className="flex items-center gap-1 rounded-md border border-slate-200 bg-white/80 px-1 py-0.5 dark:border-slate-800 dark:bg-slate-950/80"
    >
      <span
        data-testid="writer-selection-count"
        className="px-1 text-xs text-slate-500 dark:text-slate-400"
      >
        {selectedCount} selected
      </span>

      <WriterGeometryQuickPanel />
      <details className="relative text-xs">
        <summary className="cursor-pointer whitespace-nowrap px-1">Appearance</summary>
        <div className="absolute left-0 top-full z-50 min-w-48 space-y-1 rounded border bg-white p-2 shadow dark:bg-slate-900">
          <button type="button" className="block" onClick={()=>setAppearanceNotice(copyWriterAppearance().message)}>Copy appearance</button>
          <button type="button" className="block disabled:opacity-40" disabled={!clipboard} onClick={async()=>setAppearanceNotice((await applyWriterAppearance(clipboard)).message)}>Paste appearance</button>
          <button type="button" className="block disabled:opacity-40" disabled={selectedCount<2} onClick={async()=>{const source=writerAppearanceSource();setAppearanceNotice((await applyWriterAppearance(source?captureWriterAppearance(source):undefined,source?.id)).message);}}>Match selection</button>
          <select aria-label="Writer similar selection scope" value={similarScope} onChange={e=>setSimilarScope(e.target.value as typeof similarScope)}><option value="page">Source page</option><option value="document">Entire Writer document</option><option value="selection">Selection</option></select>
          <button type="button" className="block" onClick={()=>setAppearanceNotice(selectSimilarWriterAppearance(similarScope).message)}>Select similar</button>
          <input aria-label="Writer preset name" value={presetName} placeholder="Preset name" onChange={e=>setPresetName(e.target.value)}/>
          <button type="button" className="block disabled:opacity-40" disabled={!presetName.trim()} onClick={async()=>{const source=writerAppearanceSource();if(source&&await saveAppearancePreset(presetName,captureWriterAppearance(source))){setPresetName('');setAppearanceNotice('Preset saved.');}}}>Save preset</button>
          <select aria-label="Writer appearance preset" value={presetId} onChange={e=>setPresetId(e.target.value)}><option value="">Appearance preset</option>{presets.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <button type="button" className="block disabled:opacity-40" disabled={!presets.some(p=>p.id===presetId)} onClick={async()=>setAppearanceNotice((await applyWriterAppearance(presets.find(p=>p.id===presetId)?.snapshot)).message)}>Apply preset</button>
          <p role="status">{appearanceNotice}</p>
        </div>
      </details>
      <QuickAction label="Copy" title="Copy selected Writer elements" onClick={() => { void run(copySelectedWriterElementsToClipboard()); }} />
      <QuickAction label="Paste" title="Paste copied Writer elements" onClick={() => { void run(pasteWriterClipboardElements()); }} />
      <QuickAction label="Duplicate" title="Duplicate selected Writer elements" onClick={() => { void run(duplicateSelectedWriterElements()); }} />
      <QuickAction label="Remove" title="Remove selected Writer elements" onClick={() => { void run(deleteSelectedWriterElements()); }} />
      <QuickAction label="Lock" title="Lock or unlock selected Writer elements" onClick={() => { void run(toggleLockSelectedWriterElements()); }} />
      <QuickAction label="Hide" title="Hide selected Writer elements" onClick={() => { void run(hideSelectedWriterElements()); }} />
      <QuickAction label="Front" title="Bring active Writer element to front" onClick={() => { void run(bringSelectedWriterElementToFront()); }} />
      <QuickAction label="Back" title="Send active Writer element to back" onClick={() => { void run(sendSelectedWriterElementToBack()); }} />

      {editableCount >= 2 ? (
        <>
          <span className="mx-1 h-5 w-px bg-slate-200 dark:bg-slate-800" aria-hidden="true" />
          <QuickAction label="L" title="Align left" onClick={() => align('left')} />
          <QuickAction label="C" title="Align center" onClick={() => align('center')} />
          <QuickAction label="R" title="Align right" onClick={() => align('right')} />
          <QuickAction label="T" title="Align top" onClick={() => align('top')} />
          <QuickAction label="M" title="Align middle" onClick={() => align('middle')} />
          <QuickAction label="B" title="Align bottom" onClick={() => align('bottom')} />
        </>
      ) : null}

      {editableCount >= 3 ? (
        <>
          <span className="mx-1 h-5 w-px bg-slate-200 dark:bg-slate-800" aria-hidden="true" />
          <QuickAction label="Dist H" title="Distribute horizontally" onClick={() => distribute('horizontal')} />
          <QuickAction label="Dist V" title="Distribute vertically" onClick={() => distribute('vertical')} />
        </>
      ) : null}
    </div>
  );
};

interface QuickActionProps {
  label: string;
  title: string;
  onClick: () => void;
}

const QuickAction: React.FC<QuickActionProps> = ({ label, title, onClick }) => (
  <Tooltip content={title}>
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={onClick}
      title={title}
      aria-label={title}
      className="h-7 px-2 text-xs"
    >
      {label}
    </Button>
  </Tooltip>
);
