import { useEffect, useId, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useAnnotationStore } from '@/core/annotations/store';
import { useSessionStore } from '@/core/session/store';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { useActiveStandaloneCad } from '@/core/engineering-canvas/standaloneDocument';
import { useEnggTools } from './EnggTools';
import { createPaletteCommands, searchPaletteCommands, type PaletteCommand } from './commandPaletteActions';

interface CommandPaletteProps {
  initialFilter?: string;
  onClose: () => void;
  onToggleTheme: () => void;
  onFindDocument?: () => void;
  onOpenSettings?: () => void;
  canOpenAutomate: boolean;
  onOpenAutomate: () => void;
  onOpenMacroStudio: () => void;
}

export function CommandPalette({ initialFilter = '', onClose, ...actions }: CommandPaletteProps) {
  const [filter, setFilter] = useState(initialFilter);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeOptionRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const inputId = useId();
  const resultsId = useId();
  const hasPdf = useSessionStore((state) => Boolean(state.workingBytes));
  const dirty = useSessionStore((state) => state.isDirty);
  const recoveryIncomplete = useAnnotationStore((state) => state.nativeIntegrity.status === 'INCOMPLETE' || state.nativeIntegrity.status === 'FAILED');
  const blankWriter = useWriterV2Store((state) => state.documentMeta?.mode === 'blankDocument');
  const standaloneCad = Boolean(useActiveStandaloneCad());
  const engg = useEnggTools();
  const pdfTools = engg?.pdfTools;
  const commands = searchPaletteCommands(createPaletteCommands({
    ...actions,
    hasPdf,
    canDownloadRecovery: dirty || recoveryIncomplete,
    blankWriter,
    standaloneCad,
    onOpenCadDrawing: engg?.openCadDrawing,
    onEnggTool: pdfTools && !pdfTools.busy ? pdfTools.run : undefined,
  }), filter);
  const activeIndex = Math.min(selectedIndex, commands.length - 1);
  const current = commands[activeIndex];
  const optionId = (command: PaletteCommand) => `${resultsId}-${command.id}`;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    inputRef.current?.focus();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  useEffect(() => {
    activeOptionRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, filter]);

  function dismiss(run?: () => void) {
    // Close before dispatch: modal focus is restored before opening a picker
    // or transferring focus to Find, without losing the user's activation.
    dialogRef.current?.close();
    onClose();
    run?.();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-modal="true"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key !== 'Tab') return;
        event.preventDefault();
        if (document.activeElement === inputRef.current) closeRef.current?.focus();
        else inputRef.current?.focus();
      }}
      onCancel={(event) => { event.preventDefault(); dismiss(); }}
      onClick={(event) => { if (event.target === event.currentTarget) dismiss(); }}
      className="fixed inset-x-0 top-8 bottom-auto mx-auto mt-0 w-[calc(100%-1rem)] max-w-lg rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:top-24"
    >
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2 dark:border-slate-700">
        <h2 id={titleId} className="text-sm font-semibold">Command Palette</h2>
        <button ref={closeRef} type="button" aria-label="Close Command Palette" onClick={() => dismiss()}
          className="grid size-9 place-items-center rounded hover:bg-slate-100 dark:hover:bg-slate-800">
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-700">
        <Search size={16} aria-hidden="true" />
        <label htmlFor={inputId} className="sr-only">Search app commands</label>
        <input
          id={inputId}
          ref={inputRef}
          role="combobox"
          aria-autocomplete="list"
          aria-controls={resultsId}
          aria-expanded="true"
          aria-activedescendant={current ? optionId(current) : undefined}
          autoComplete="off"
          placeholder="Try Canvas, OCR, or page size"
          value={filter}
          onChange={(event) => { setFilter(event.target.value); setSelectedIndex(0); }}
          onKeyDown={(event) => {
            if (!commands.length || event.nativeEvent.isComposing) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const step = event.key === 'ArrowDown' ? 1 : -1;
              setSelectedIndex((activeIndex + step + commands.length) % commands.length);
            } else if (event.key === 'Enter' && current) {
              event.preventDefault();
              dismiss(current.run);
            }
          }}
          className="min-w-0 flex-1 rounded bg-transparent text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 sm:text-sm"
        />
      </div>
      {commands.length === 0 && <p role="status" className="px-4 py-5 text-sm">No matching commands for this workspace.</p>}
      <div id={resultsId} role="listbox" aria-label="Matching app commands"
        className="max-h-[min(24rem,calc(100dvh-12rem))] overflow-y-auto py-1">
        {commands.map((command, index) => {
          const selected = activeIndex === index;
          const showSection = commands[index - 1]?.section !== command.section;
          return (
            <div role="presentation" key={command.id}>
              {showSection && <div aria-hidden="true" className="px-4 pb-0.5 pt-2 text-xs font-semibold text-slate-600 dark:text-slate-300">{command.section}</div>}
              <div id={optionId(command)} role="option" aria-selected={selected}
                ref={selected ? activeOptionRef : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => dismiss(command.run)}
                className={`flex min-h-11 cursor-pointer items-center gap-3 px-4 text-sm sm:min-h-9 ${selected ? 'bg-blue-100 text-blue-950 dark:bg-blue-950 dark:text-blue-100' : ''}`}>
                <command.Icon size={16} aria-hidden="true" className="shrink-0" />
                <span>{command.label}<span className="sr-only">, {command.section}</span></span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="border-t border-slate-200 px-4 py-2 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300">
        Search actions here. Use Find in document for PDF text.
      </div>
    </dialog>
  );
}
