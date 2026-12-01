import { writerFooterAppearance, WRITER_FOOTER_MIN_BOTTOM_MARGIN } from '@/core/writer-v2/writerRunningFooter';
import React from 'react';
import type {
  WriterPagePreset,
  WriterPageSetupV2,
  WriterPageTemplateKind,
} from '@/core/writer-v2/types';
import { writerHeaderAppearance, WRITER_HEADER_MAX_LENGTH, WRITER_HEADER_MIN_TOP_MARGIN } from '@/core/writer-v2/writerRunningHeader';
import { createWriterPageSetup } from '@/core/writer-v2/writerDocumentMode';
import {
  ALL_PAGE_TEMPLATE_KINDS,
  PAGE_TEMPLATE_PRESETS,
  getDefaultPageTemplateOptions,
} from '@/core/writer-v2/templates/pageTemplates';

export interface BlankDocumentPageSetupDialogProps {
  open: boolean;
  pageSetup: WriterPageSetupV2;
  onCancel: () => void;
  onApply: (pageSetup: WriterPageSetupV2) => void;
}

export const BlankDocumentPageSetupDialog: React.FC<BlankDocumentPageSetupDialogProps> = ({
  open,
  pageSetup,
  onCancel,
  onApply,
}) => {
  const [runningHeader, setRunningHeader] = React.useState(pageSetup.runningHeader ?? '');
  const [headerAppearance, setHeaderAppearance] = React.useState(() => writerHeaderAppearance(pageSetup));
  const [footer, setFooter] = React.useState(() => writerFooterAppearance(pageSetup));
  const [preset, setPreset] = React.useState<WriterPagePreset>(pageSetup.preset);
  const [templateKind, setTemplateKind] = React.useState<WriterPageTemplateKind>(
    pageSetup.pageTemplate?.kind ?? 'blank',
  );
  const [templateSpacing, setTemplateSpacing] = React.useState<number | undefined>(
    pageSetup.pageTemplate?.spacing,
  );
  const [width, setWidth] = React.useState(pageSetup.width);
  const [height, setHeight] = React.useState(pageSetup.height);
  const [marginTop, setMarginTop] = React.useState(pageSetup.marginTop);
  const [marginRight, setMarginRight] = React.useState(pageSetup.marginRight);
  const [marginBottom, setMarginBottom] = React.useState(pageSetup.marginBottom);
  const [marginLeft, setMarginLeft] = React.useState(pageSetup.marginLeft);
  const [backgroundColor, setBackgroundColor] = React.useState(pageSetup.backgroundColor ?? '#ffffff');

  React.useEffect(() => {
    if (!open) return;

    // The dialog owns a local draft that must reset from committed page setup on every open.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPreset(pageSetup.preset);
    setRunningHeader(pageSetup.runningHeader ?? '');
    setHeaderAppearance(writerHeaderAppearance(pageSetup));
    setFooter(writerFooterAppearance(pageSetup));
    setTemplateKind(pageSetup.pageTemplate?.kind ?? 'blank');
    setTemplateSpacing(pageSetup.pageTemplate?.spacing);
    setWidth(pageSetup.width);
    setHeight(pageSetup.height);
    setMarginTop(pageSetup.marginTop);
    setMarginRight(pageSetup.marginRight);
    setMarginBottom(pageSetup.marginBottom);
    setMarginLeft(pageSetup.marginLeft);
    setBackgroundColor(pageSetup.backgroundColor ?? '#ffffff');
  }, [open, pageSetup]);

  if (!open) {
    return null;
  }

  const applyPreset = (nextPreset: WriterPagePreset) => {
    setPreset(nextPreset);

    if (nextPreset === 'Custom') {
      return;
    }

    const setup = createWriterPageSetup(nextPreset, {
      marginTop,
      marginRight,
      marginBottom,
      marginLeft,
      backgroundColor,
    });

    setWidth(setup.width);
    setHeight(setup.height);
  };

  const submit = () => {
    const pageTemplate = templateKind !== 'blank'
      ? {
          ...getDefaultPageTemplateOptions(templateKind),
          ...(typeof templateSpacing === 'number' && templateSpacing > 0 ? { spacing: templateSpacing } : {}),
        }
      : { kind: 'blank' as const };

    const next = createWriterPageSetup(preset, {
      width,
      height,
      marginTop,
      marginRight,
      marginBottom,
      marginLeft,
      backgroundColor,
      pageTemplate,
      pageTemplates: pageSetup.pageTemplates,
      runningHeader,
      runningHeaderAlignment: headerAppearance.alignment,
      runningHeaderRule: headerAppearance.rule,
      runningHeaderRuleColor: headerAppearance.ruleColor,
      runningFooter: footer.text,
      runningFooterAlignment: footer.alignment,
      footerPageNumbers: footer.pageNumbers,
    });
    onApply({
      ...next,
      runningHeader: next.runningHeader,
      runningHeaderAlignment: next.runningHeaderAlignment,
      runningHeaderRule: next.runningHeaderRule,
      runningHeaderRuleColor: next.runningHeaderRuleColor,
      runningFooter: next.runningFooter,
      runningFooterAlignment: next.runningFooterAlignment,
      footerPageNumbers: next.footerPageNumbers,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Blank document page setup"
      data-testid="blank-document-page-setup-dialog"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/40 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onCancel();
        }
      }}
    >
      <div className="w-full max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 shadow-xl dark:border-slate-800 dark:bg-slate-950">
        <div className="mb-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-50">
            Page setup
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Update page size, margins, and page background for this blank Writer document.
          </p>
        </div>

        <div className="space-y-3">
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Page size
            <select
              data-testid="blank-page-setup-preset-select"
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
              value={preset}
              onChange={(event) => applyPreset(event.currentTarget.value as WriterPagePreset)}
            >
              <option value="A4">A4</option>
              <option value="Letter">Letter</option>
              <option value="Legal">Legal</option>
              <option value="Custom">Custom</option>
            </select>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Width, pt
              <input
                data-testid="blank-page-setup-width-input"
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
                type="number"
                min={144}
                value={width}
                onChange={(event) => {
                  setPreset('Custom');
                  setWidth(Number(event.currentTarget.value));
                }}
              />
            </label>

            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Height, pt
              <input
                data-testid="blank-page-setup-height-input"
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
                type="number"
                min={144}
                value={height}
                onChange={(event) => {
                  setPreset('Custom');
                  setHeight(Number(event.currentTarget.value));
                }}
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Page template
              <select
                data-testid="blank-page-setup-template-select"
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
                value={templateKind}
                onChange={(event) => {
                  const nextKind = event.currentTarget.value as WriterPageTemplateKind;
                  setTemplateKind(nextKind);
                  setTemplateSpacing(PAGE_TEMPLATE_PRESETS[nextKind].defaultSpacing || undefined);
                }}
              >
                {ALL_PAGE_TEMPLATE_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {PAGE_TEMPLATE_PRESETS[kind].label}
                  </option>
                ))}
              </select>
            </label>

            {templateKind !== 'blank' && PAGE_TEMPLATE_PRESETS[templateKind].defaultSpacing > 0 ? (
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Line spacing, pt
                <input
                  data-testid="blank-page-setup-template-spacing-input"
                  className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
                  type="number"
                  min={4}
                  max={72}
                  value={templateSpacing ?? PAGE_TEMPLATE_PRESETS[templateKind].defaultSpacing}
                  onChange={(event) => setTemplateSpacing(Number(event.currentTarget.value))}
                />
              </label>
            ) : null}
          </div>

          <div className="grid grid-cols-4 gap-2">
            <MarginInput label="Top" testId="blank-page-setup-margin-top-input" value={marginTop} onChange={setMarginTop} />
            <MarginInput label="Right" testId="blank-page-setup-margin-right-input" value={marginRight} onChange={setMarginRight} />
            <MarginInput label="Bottom" testId="blank-page-setup-margin-bottom-input" value={marginBottom} onChange={setMarginBottom} />
            <MarginInput label="Left" testId="blank-page-setup-margin-left-input" value={marginLeft} onChange={setMarginLeft} />
          </div>

          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Background
            <input
              data-testid="blank-page-setup-background-input"
              className="mt-1 h-9 w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
              type="color"
              value={backgroundColor}
              onChange={(event) => setBackgroundColor(event.currentTarget.value)}
            />
          </label>

          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Running header
            <input
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
              type="text"
              maxLength={WRITER_HEADER_MAX_LENGTH}
              value={runningHeader}
              onChange={event => setRunningHeader(event.currentTarget.value)}
              aria-describedby="writer-running-header-description"
            />
            <span className="mt-1 block text-slate-500 dark:text-slate-400" id="writer-running-header-description">
              Optional text with a rule on every page. Uses at least {WRITER_HEADER_MIN_TOP_MARGIN} pt of top margin. Leave blank to remove it.
            </span>
          </label>
          {runningHeader.trim() && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-700 dark:text-slate-300">
              <label>
                Header alignment{' '}
                <select className="rounded border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
                  value={headerAppearance.alignment} onChange={event => {
                  const value = event.currentTarget.value;
                  if (value === 'left' || value === 'center' || value === 'right') {
                    setHeaderAppearance(state => ({ ...state, alignment: value }));
                  }
                }}>
                  <option value="left">Left</option>
                  <option value="center">Center</option>
                  <option value="right">Right</option>
                </select>
              </label>
              <label>
                <input type="checkbox" checked={headerAppearance.rule} onChange={event => {
                  const checked = event.currentTarget.checked;
                  setHeaderAppearance(state => ({ ...state, rule: checked }));
                }} /> Show header rule
              </label>
              {headerAppearance.rule && <label>
                Rule color{' '}
                <input type="color" value={headerAppearance.ruleColor} onChange={event => {
                  const ruleColor = event.currentTarget.value;
                  setHeaderAppearance(state => ({ ...state, ruleColor }));
                }} />
              </label>}
            </div>
          )}

          <fieldset className="space-y-2 rounded border border-slate-200 p-2 dark:border-slate-700">
            <legend className="text-xs font-medium">Footer</legend>
            <label className="block text-xs font-medium">
              Running footer
              <input className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
                maxLength={WRITER_HEADER_MAX_LENGTH} value={footer.text ?? ''}
                onChange={event => { const text = event.currentTarget.value; setFooter(state => ({ ...state, text })); }} />
            </label>
            <label className="block text-xs">
              <input type="checkbox" checked={footer.pageNumbers} onChange={event => {
                const pageNumbers = event.currentTarget.checked;
                setFooter(state => ({ ...state, pageNumbers }));
              }} /> Add page numbers (Page X of Y)
            </label>
            {Boolean(footer.text?.trim() || footer.pageNumbers) && <label className="block text-xs">
              Footer alignment{' '}
              <select className="rounded border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
                value={footer.alignment} onChange={event => {
                  const alignment = event.currentTarget.value;
                  if (alignment === 'left' || alignment === 'center' || alignment === 'right') setFooter(state => ({ ...state, alignment }));
                }}>
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </label>}
            <p className="text-xs text-slate-500">Repeats on every page. Uses at least {WRITER_FOOTER_MIN_BOTTOM_MARGIN} pt of bottom margin.</p>
          </fieldset>

          <div
            data-testid="blank-page-setup-summary"
            className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
          >
            {PAGE_TEMPLATE_PRESETS[templateKind].label} · {Math.round(width)} × {Math.round(height)} pt · margins {Math.round(marginTop)} / {Math.round(marginRight)} / {Math.round(marginBottom)} / {Math.round(marginLeft)} pt
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            data-testid="blank-page-setup-cancel-button"
            onClick={onCancel}
            className="rounded px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-900"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="blank-page-setup-apply-button"
            onClick={submit}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
          >
            Apply
          </button>
        </div>
      </div>
    </div>
  );
};

interface MarginInputProps {
  label: string;
  testId: string;
  value: number;
  onChange: (value: number) => void;
}

const MarginInput: React.FC<MarginInputProps> = ({ label, testId, value, onChange }) => (
  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
    {label}
    <input
      data-testid={testId}
      className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
      type="number"
      min={0}
      value={value}
      onChange={(event) => onChange(Number(event.currentTarget.value))}
    />
  </label>
);
