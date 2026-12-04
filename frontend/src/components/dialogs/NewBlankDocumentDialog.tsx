import React from 'react';
import { Box, FileText, NotebookPen, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { WriterPageTemplateBackground } from '@/components/writer-v2/WriterPageTemplateBackground';
import type { DimensionUnit } from '@/core/annotations/calibration';
import { STANDARD_CALIBRATION_PRESETS } from '@/core/annotations/calibration';
import type { BlankDocumentMode, BlankDocumentRequest } from '@/core/document/blankDocumentTypes';
import { resolveDialogPageSetup } from '@/core/writer-v2/blankWriterPageSetup';
import { ALL_PAGE_TEMPLATE_KINDS, PAGE_TEMPLATE_PRESETS } from '@/core/writer-v2/templates/pageTemplates';
import { WRITER_PAGE_PRESETS, type WriterPagePreset, type WriterPageTemplateKind } from '@/core/writer-v2/types';

const MODES = {
  pdf: { icon: FileText, name: 'PDF', description: 'Create an editable PDF', action: 'Create PDF', destination: 'Opens in the PDF workspace' },
  writer: { icon: NotebookPen, name: 'Writer', description: 'Compose text and tables', action: 'Create Writer document', destination: 'Opens in the Write workspace' },
  canvas: { icon: Box, name: 'Canvas / 3D Canvas', description: 'Draft geometry in 2D', action: 'Create Canvas', destination: 'Opens in the 2D drafting workspace' },
};
const MODE_ORDER = ['pdf', 'writer', 'canvas'] as const;
const SIZES = ['A4', 'Letter', 'Legal', 'A3', 'Custom'] as const;
const UNITS: DimensionUnit[] = ['mm', 'cm', 'm', 'in', 'ft'];
const SCALE_RATIOS = STANDARD_CALIBRATION_PRESETS.map(({ scaleRatio }) => scaleRatio).sort((a, b) => a - b);
const FIELD = 'mt-1 block w-full min-h-10 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100';
const LABEL = 'block min-w-0 text-xs font-semibold text-slate-700 dark:text-slate-300';
const MM_PER_POINT = 25.4 / 72;

type Draft = {
  title: string;
  size: WriterPagePreset | 'A3';
  orientation: 'portrait' | 'landscape';
  pages: string;
  dimensionUnit: 'mm' | 'in' | 'pt';
  width: string;
  height: string;
  template: WriterPageTemplateKind;
  spacing: string;
  margins: 'normal' | 'narrow' | 'custom';
  customMargin: string;
  unit: DimensionUnit;
  scale: string;
  grid: boolean;
  snap: boolean;
  pdfBacked: boolean;
};

export interface BlankReplacementConfirmation {
  saveUnavailable?: string;
}

type Props = {
  initialMode: BlankDocumentMode;
  trigger?: HTMLElement;
  busy: boolean;
  error: string | null;
  confirmation: BlankReplacementConfirmation | null;
  onCancel: () => void;
  onCreate: (request: BlankDocumentRequest) => void;
  onKeepEditing: () => void;
  onConfirm: (save: boolean) => void;
};

function createDraft(mode: BlankDocumentMode): Draft {
  const isWriter = mode === 'writer';
  return {
    title: mode === 'canvas' ? 'Untitled drawing' : 'Untitled document',
    size: 'A4', orientation: mode === 'canvas' ? 'landscape' : 'portrait', pages: '1',
    dimensionUnit: isWriter ? 'pt' : 'mm', width: isWriter ? '595.28' : '210', height: isWriter ? '841.89' : '297',
    template: 'blank', spacing: '', margins: 'normal', customMargin: '72',
    unit: 'mm', scale: '1', grid: true, snap: false, pdfBacked: false,
  };
}

function resolveSize(draft: Draft) {
  let width: number;
  let height: number;
  if (draft.size === 'Custom') {
    const factor = { mm: 1 / MM_PER_POINT, in: 72, pt: 1 }[draft.dimensionUnit];
    width = Number(draft.width) * factor;
    height = Number(draft.height) * factor;
  } else if (draft.size === 'A3') {
    width = 297 / MM_PER_POINT;
    height = 420 / MM_PER_POINT;
  } else {
    ({ width, height } = WRITER_PAGE_PRESETS[draft.size]);
  }
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  return draft.orientation === 'landscape' ? { width: long, height: short } : { width: short, height: long };
}

function setupRequest(mode: BlankDocumentMode, d: Draft) {
  const title = d.title.trim() || createDraft(mode).title;
  const size = resolveSize(d);
  const pageCount = Number(d.pages);
  const margin = d.margins === 'normal' ? 72 : d.margins === 'narrow' ? 36 : Number(d.customMargin);
  const spacing = Number(d.spacing);
  const errors: Record<string, string> = {};
  if (!Object.values(size).every((value) => value >= 144 && value <= 2400)) {
    errors.size = 'Enter dimensions between 144 and 2400 pt (50.8–846.7 mm).';
  }
  if (mode !== 'canvas' && (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 100)) {
    errors.pages = 'Enter a whole number from 1 to 100.';
  }
  if (mode === 'writer') {
    if ((d.margins === 'custom' && !d.customMargin) || margin < 0 || margin > Math.min(size.width, size.height) / 2 - 1) {
      errors.margins = 'Enter a margin that leaves a writable area.';
    }
    if (PAGE_TEMPLATE_PRESETS[d.template].defaultSpacing > 0 && !(spacing >= 4 && spacing <= 72)) {
      errors.spacing = 'Enter spacing from 4 to 72 pt.';
    }
  }
  if (mode === 'canvas' && !(Number(d.scale) > 0 && Number.isFinite(Number(d.scale)))) {
    errors.scale = 'Enter a positive scale denominator.';
  }
  let request: BlankDocumentRequest;
  if (mode === 'writer') {
    request = {
      mode, title, pageCount,
      pageSetup: resolveDialogPageSetup({
        preset: d.size === 'A3' ? 'Custom' : d.size, orientation: d.orientation,
        customWidth: size.width, customHeight: size.height, marginPreset: d.margins,
        customMargin: margin, templateKind: d.template, templateSpacing: spacing,
      }),
    };
  } else if (mode === 'canvas') {
    request = { mode, title, ...size, grid: d.grid, snap: d.snap, ...(d.pdfBacked?{pdfBacked:true}:{}), calibration: { unit: d.unit, scaleRatio: Number(d.scale), precision: d.unit === 'mm' ? 1 : 2 } };
  } else {
    request = { mode, title, ...size, pageCount };
  }
  return { size, margin, request, errors };
}

export function NewBlankDocumentDialog({
  initialMode, trigger, busy, error, confirmation, onCancel, onCreate, onKeepEditing, onConfirm,
}: Props) {
  const [mode, setMode] = React.useState(initialMode);
  const [drafts, setDrafts] = React.useState(() => ({
    pdf: createDraft('pdf'), writer: createDraft('writer'), canvas: createDraft('canvas'),
  }));
  const [attempted, setAttempted] = React.useState(false);
  const [customScale, setCustomScale] = React.useState(false);
  const dialog = React.useRef<HTMLDialogElement>(null);
  const tabList = React.useRef<HTMLDivElement>(null);
  const confirmHeading = React.useRef<HTMLHeadingElement>(null);
  const id = React.useId();
  const d = drafts[mode];
  const { errors, margin, request, size } = setupRequest(mode, d);
  const isWriter = mode === 'writer';
  const isCanvas = mode === 'canvas';
  const template = PAGE_TEMPLATE_PRESETS[d.template];

  React.useLayoutEffect(() => {
    const el = dialog.current;
    const previous = trigger ?? document.activeElement;
    if (el?.showModal) el.showModal();
    else el?.setAttribute('open', '');
    tabList.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    return () => {
      el?.close?.();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [trigger]);

  React.useEffect(() => {
    if (confirmation) confirmHeading.current?.focus();
  }, [confirmation]);

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDrafts((current) => ({ ...current, [mode]: { ...current[mode], [key]: value } }));
  }

  function chooseMode(next: BlankDocumentMode) {
    setAttempted(false);
    setMode(next);
  }

  function textField(label: string, key: 'title' | 'width' | 'height' | 'pages' | 'spacing' | 'customMargin' | 'scale', errorKey: string = key) {
    const issue = attempted ? errors[errorKey] : undefined;
    return (
      <label className={LABEL}>
        {label}
        <input
          className={FIELD} value={d[key]} onChange={(e) => update(key, e.target.value)}
          type={key === 'title' ? 'text' : 'number'} step={key === 'pages' ? 1 : 'any'}
          maxLength={key === 'title' ? 120 : undefined} aria-invalid={issue ? true : undefined}
          aria-describedby={issue ? `${id}-${key}-error` : undefined}
        />
        {issue && <span id={`${id}-${key}-error`} className="mt-1 block font-normal text-red-700 dark:text-red-300">{issue}</span>}
      </label>
    );
  }

  const validSize = !errors.size;
  const sizeLabel = validSize ? `${Number((size.width * MM_PER_POINT).toFixed(1))} × ${Number((size.height * MM_PER_POINT).toFixed(1))} mm` : 'Enter a valid sheet size';

  return (
    <dialog
      ref={dialog} aria-labelledby={`${id}-title`} aria-modal="true" data-testid="blank-document-create-dialog"
      className="fixed inset-0 m-auto h-dvh max-h-dvh w-full max-w-none overflow-hidden border-0 bg-white p-0 text-slate-900 shadow-2xl [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-offset-2 [&_button:focus-visible]:outline-blue-600 backdrop:bg-slate-950/55 sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:w-[min(52rem,calc(100%_-_2rem))] sm:rounded-2xl sm:border sm:border-slate-200 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
      onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}
    >
      <form className="flex h-full max-h-[inherit] flex-col" noValidate onSubmit={(event) => {
        event.preventDefault();
        if (busy || confirmation) return;
        setAttempted(true);
        if (!Object.keys(errors).length) onCreate(request);
      }}>
        <header className="flex shrink-0 items-start justify-between gap-3 px-4 pb-3 pt-4 sm:px-6 sm:pt-6">
          <div>
            <h2 id={`${id}-title`} className="text-lg font-bold sm:text-xl">New Blank Document</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">Choose what you want to create.</p>
          </div>
          <button type="button" aria-label="Close" disabled={busy} onClick={onCancel} className="grid size-11 shrink-0 place-items-center rounded-md hover:bg-slate-100 dark:hover:bg-slate-800"><X className="size-5" /></button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5 sm:px-6">
          {confirmation ? (
            <section className="rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
              <h3 ref={confirmHeading} tabIndex={-1} className="font-semibold">The current document has unsaved work</h3>
              <p className="mt-2 text-sm">Save or discard your changes before creating a new document. The current workspace remains open until creation succeeds.</p>
              {confirmation.saveUnavailable && <p className="mt-2 text-sm">{confirmation.saveUnavailable}</p>}
            </section>
          ) : (
            <fieldset disabled={busy} className="min-w-0">
              <div role="tablist" aria-label="Document mode" ref={tabList} className="grid grid-cols-3 gap-2 sm:gap-3" onKeyDown={(event) => {
                const index = MODE_ORDER.indexOf(mode);
                const byKey: Record<string, number> = { ArrowLeft: (index + 2) % 3, ArrowRight: (index + 1) % 3, Home: 0, End: 2 };
                const target = byKey[event.key];
                if (target === undefined) return;
                event.preventDefault();
                chooseMode(MODE_ORDER[target]);
                tabList.current?.querySelectorAll('button')[target]?.focus();
              }}>
                {MODE_ORDER.map((option) => {
                  const tab = MODES[option];
                  const Icon = tab.icon;
                  return (
                    <button key={option} type="button" role="tab" id={`${id}-${option}`} aria-selected={mode === option} aria-controls={`${id}-panel`} tabIndex={mode === option ? 0 : -1}
                      onClick={() => chooseMode(option)}
                      className={`flex min-h-14 items-center justify-center gap-2 rounded-lg border px-2 py-2 text-center transition-colors sm:justify-start sm:p-3 sm:text-left ${mode === option ? 'border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950/70 dark:text-blue-200' : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900'}`}>
                      <Icon aria-hidden="true" className="hidden size-5 shrink-0 sm:block" />
                      <span>
                        <span className="block text-xs font-semibold sm:text-sm">{tab.name}</span>
                        <span aria-hidden="true" className="hidden text-xs text-slate-600 sm:block dark:text-slate-400">{tab.description}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${mode}`} className="mt-5 grid min-w-0 gap-4 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <div className="grid min-w-0 grid-cols-2 content-start gap-3">
                  <div className="col-span-2">{textField(isCanvas ? 'Drawing name' : 'Document name', 'title')}</div>
                  <label className={LABEL}>{isCanvas ? 'Sheet size' : 'Page size'}
                    <select className={FIELD} value={d.size} onChange={(e) => update('size', e.target.value as Draft['size'])}>
                      {SIZES.filter((value) => !isWriter || value !== 'A3').map((value) => <option key={value}>{value}</option>)}
                    </select>
                  </label>
                  <label className={LABEL}>Orientation
                    <select className={FIELD} value={d.orientation} onChange={(e) => update('orientation', e.target.value as Draft['orientation'])}>
                      <option value="portrait">Portrait</option><option value="landscape">Landscape</option>
                    </select>
                  </label>
                  {d.size === 'Custom' && <>
                    {!isWriter && <label className={`${LABEL} col-span-2`}>Dimension unit
                      <select className={FIELD} value={d.dimensionUnit} onChange={(e) => {
                        const next = e.target.value as 'mm' | 'in';
                        const factor = next === 'in' ? 1 / 25.4 : 25.4;
                        setDrafts((current) => ({ ...current, [mode]: {
                          ...d, dimensionUnit: next,
                          width: d.width ? String(Number((Number(d.width) * factor).toFixed(6))) : '',
                          height: d.height ? String(Number((Number(d.height) * factor).toFixed(6))) : '',
                        } }));
                      }}>
                        <option value="mm">Millimetres</option><option value="in">Inches</option>
                      </select>
                    </label>}
                    {textField(`Width (${d.dimensionUnit})`, 'width', 'size')}
                    {textField(`Height (${d.dimensionUnit})`, 'height', 'size')}
                  </>}
                  {isWriter && <>
                    <label className={LABEL}>Page template
                      <select className={FIELD} value={d.template} onChange={(e) => {
                        const next = e.target.value as WriterPageTemplateKind;
                        setDrafts((current) => ({ ...current, writer: { ...d, template: next, spacing: String(PAGE_TEMPLATE_PRESETS[next].defaultSpacing) } }));
                      }}>
                        {ALL_PAGE_TEMPLATE_KINDS.map((kind) => <option key={kind} value={kind}>{PAGE_TEMPLATE_PRESETS[kind].label}</option>)}
                      </select>
                    </label>
                    <label className={LABEL}>Margins
                      <select className={FIELD} value={d.margins} onChange={(e) => update('margins', e.target.value as Draft['margins'])}>
                        <option value="normal">Normal · 72 pt</option><option value="narrow">Narrow · 36 pt</option><option value="custom">Custom</option>
                      </select>
                      {attempted && d.margins !== 'custom' && errors.margins && <span className="mt-1 block font-normal text-red-700 dark:text-red-300">{errors.margins}</span>}
                    </label>
                  </>}
                  {!isCanvas && textField('Initial pages', 'pages')}
                  {isWriter && template.defaultSpacing > 0 && textField('Template spacing (pt)', 'spacing')}
                  {isWriter && d.margins === 'custom' && textField('Custom margin (pt)', 'customMargin', 'margins')}
                  {isCanvas && <>
                    <label className={LABEL}>Measurement unit
                      <select className={FIELD} value={d.unit} onChange={(e) => update('unit', e.target.value as DimensionUnit)}>
                        {UNITS.map((unit) => <option key={unit}>{unit}</option>)}
                      </select>
                    </label>
                    <label className={LABEL}>Drawing scale
                      <select className={FIELD} value={customScale ? 'custom' : d.scale} onChange={(e) => {
                        const next = e.target.value;
                        setCustomScale(next === 'custom');
                        if (next !== 'custom') update('scale', next);
                      }}>
                        {SCALE_RATIOS.map((ratio) => <option key={ratio} value={ratio}>1:{ratio}{ratio === 1 ? ' · Full scale' : ''}</option>)}
                        <option value="custom">Custom</option>
                      </select>
                    </label>
                    {customScale && <div className="col-span-2">{textField('Scale denominator (1 : x)', 'scale')}</div>}
                    <label className="col-span-2 flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={d.pdfBacked} onChange={e=>update('pdfBacked',e.target.checked)}/>PDF-backed drawing (legacy annotation / 3D tools)</label>
                    <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={d.grid} onChange={(e) => update('grid', e.target.checked)} /> Show grid</label>
                    <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={d.grid && d.snap} disabled={!d.grid} onChange={(e) => update('snap', e.target.checked)} /> Snap to grid</label>
                  </>}
                </div>

                <aside className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4 dark:border-slate-800 dark:bg-slate-900">
                  <h3 className="hidden text-xs font-semibold sm:block">{isWriter ? 'Template preview' : isCanvas ? 'Drawing sheet preview' : 'Page preview'}</h3>
                  <div className="hidden h-40 items-center justify-center sm:flex" aria-hidden="true">
                    {validSize && <div className="relative rounded-sm border border-slate-300 bg-white shadow-sm"
                      style={{ width: Math.min(170, 125 * size.width / size.height), aspectRatio: `${size.width} / ${size.height}` }}>
                      {request.mode === 'writer' && (
                        <>
                          <WriterPageTemplateBackground pageSetup={request.pageSetup} />
                          <div className="pointer-events-none absolute border border-slate-200" style={{
                            inset: `${request.pageSetup.marginTop / size.height * 100}% ${request.pageSetup.marginLeft / size.width * 100}%`,
                          }} />
                        </>
                      )}
                      {isCanvas && d.grid && (
                        <div className="absolute inset-1 bg-[linear-gradient(#c4d9f1_1px,transparent_1px),linear-gradient(90deg,#c4d9f1_1px,transparent_1px)] bg-[length:8px_8px]" />
                      )}
                    </div>}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">{d.size} {d.orientation} · {sizeLabel}{isCanvas ? ` · 1:${d.scale} · ${d.unit}` : ` · ${d.pages || '–'} page${d.pages === '1' ? '' : 's'}`}</p>
                  {isWriter && <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{template.label} · {margin} pt margins</p>}
                  {isCanvas && <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">{d.pdfBacked?<>Open 3D from <strong>CAD &amp; Scale → 3D Canvas</strong>. PDF saves supported drawing marks.</>:<>Create a native 2D drawing without a PDF. Save CAD drawing preserves editable geometry, sheet scale and grid settings.</>}</p>}
                </aside>
              </div>
            </fieldset>
          )}
          {error && <p className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200" role="alert">{error}</p>}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-4 py-3 sm:px-6 dark:border-slate-800">
          {confirmation ? <React.Fragment key="confirmation">
            <Button type="button" variant="secondary" disabled={busy} onClick={onKeepEditing}>Keep editing</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={(event) => { event.preventDefault(); onConfirm(false); }}>Discard and create</Button>
            <Button type="button" disabled={busy || Boolean(confirmation.saveUnavailable)} onClick={(event) => { event.preventDefault(); onConfirm(true); }}>Save and create</Button>
          </React.Fragment> : <React.Fragment key="settings">
            <span className="mr-auto hidden text-xs text-slate-500 sm:block dark:text-slate-400">{MODES[mode].destination}</span>
            <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Button>
            <Button type="submit" disabled={busy}>{MODES[mode].action}</Button>
          </React.Fragment>}
          {busy && <span role="status" className="w-full text-right text-xs text-slate-600 dark:text-slate-400">Working…</span>}
        </footer>
      </form>
    </dialog>
  );
}
