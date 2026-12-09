import { LocalFontSettings } from './LocalFontSettings';
import { NativeEvidenceSettings } from './NativeEvidenceSettings';
import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp, FileText, FlaskConical, Monitor, Moon, PanelsTopLeft, Sun, Type, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { APP_BRAND } from '@/core/appBrand';
import { useEditorStore } from '@/core/editor/store';
import { useSessionStore } from '@/core/session/store';
import { useDarkMode } from '@/hooks/useDarkMode';

const sectionClass = 'scroll-mt-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-700 dark:bg-slate-900';
const focusClass = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';

const appearanceChoices = [
  { value: 'system', label: 'System', detail: 'Follow this device', Icon: Monitor },
  { value: 'light', label: 'Light', detail: 'Always use light colors', Icon: Sun },
  { value: 'dark', label: 'Dark', detail: 'Always use dark colors', Icon: Moon },
] as const;

interface SettingsPanelProps {
  isMobile: boolean;
  onClose: () => void;
  fallbackFocus: RefObject<HTMLButtonElement | null>;
  mockEnabled: boolean;
  mockLoading: boolean;
  onOpenMockPdf: () => void;
}

export function SettingsPanel({ isMobile, onClose, fallbackFocus, mockEnabled, mockLoading, onOpenMockPdf }: SettingsPanelProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const { themeChoice, setThemeChoice, isDarkMode } = useDarkMode();
  const sidebarVisible = useEditorStore((state) => state.leftPanelWidth > 0.1);
  const inspectorVisible = useEditorStore((state) => state.rightPanelWidth > 0.1);
  const setSidebarVisible = useEditorStore((state) => state.setLeftPanelVisible);
  const setInspectorVisible = useEditorStore((state) => state.setRightPanelVisible);
  const resetPanelLayout = useEditorStore((state) => state.resetPanelLayout);
  const fileName = useSessionStore((state) => state.fileName);
  const pageCount = useSessionStore((state) => state.pageCount);
  const currentPage = useSessionStore((state) => state.viewState.currentPage);
  const zoom = useSessionStore((state) => state.viewState.zoom);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement;
    const fallback = fallbackFocus.current;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    titleRef.current?.focus();
    return () => {
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
      else if (fallback?.isConnected) fallback.focus();
    };
  }, [fallbackFocus]);

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby="docplane-settings-title"
      aria-modal="true"
      className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none bg-slate-50 p-0 text-slate-950 backdrop:bg-slate-900/50 dark:bg-slate-950 dark:text-slate-100"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
    >
      <div className="flex h-full min-h-0 flex-col">
        <header className="shrink-0 border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-2 sm:px-8 sm:py-4">
            <div>
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">{APP_BRAND}</p>
              <h1 ref={titleRef} tabIndex={-1} id="docplane-settings-title" className="text-xl font-semibold focus:outline-none sm:text-2xl">Settings</h1>
            </div>
            <Button variant="secondary" className={focusClass} onClick={onClose} aria-label="Close settings">
              <X className="mr-1.5 h-4 w-4" aria-hidden="true" /> Done
            </Button>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto grid max-w-5xl gap-4 px-4 py-4 sm:px-8 md:grid-cols-[12rem_minmax(0,1fr)] md:gap-8 md:py-8">
            <nav aria-label="Settings sections" className="flex flex-wrap gap-1.5 self-start md:sticky md:top-4 md:flex-col">
              {[
                { id: 'appearance', label: 'Appearance', Icon: Sun },
                { id: 'workspace', label: 'Workspace', Icon: PanelsTopLeft },
                { id: 'document', label: 'Current document', Icon: FileText },
                { id: 'fonts', label: 'PDF fonts', Icon: Type },
                { id: 'evidence', label: 'Document performance', Icon: Monitor },
                { id: 'help', label: 'Shortcuts & help', Icon: CircleHelp },
              ].map(({ id, label, Icon }) => (
                <a key={id} href={`#docplane-settings-${id}`} onClick={(event) => {
                  event.preventDefault();
                  const section = dialogRef.current?.querySelector<HTMLElement>(`#docplane-settings-${id}`);
                  section?.focus({ preventScroll: true });
                  section?.scrollIntoView({ block: 'start' });
                }} className={`flex min-h-10 items-center gap-2 rounded-md px-2.5 text-sm font-medium hover:bg-slate-200/60 dark:hover:bg-slate-800 ${focusClass}`}>
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />{label}
                </a>
              ))}
            </nav>
            <div className="min-w-0 space-y-4">
              <section id="docplane-settings-appearance" tabIndex={-1} className={sectionClass} aria-labelledby="docplane-settings-appearance-heading">
                <h2 id="docplane-settings-appearance-heading" className="text-lg font-semibold">Appearance</h2>
                <p className="mb-4 mt-1 text-sm text-slate-600 dark:text-slate-300">Applies throughout the app. Your choice is saved in this browser when available.</p>
                <fieldset>
                  <legend className="sr-only">Color theme</legend>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {appearanceChoices.map(({ value, label, detail, Icon }) => (
                      <label key={value} className="flex min-h-12 cursor-pointer items-start gap-2 rounded-lg border border-slate-200 p-2.5 hover:border-blue-500 has-checked:border-blue-500 has-checked:bg-blue-50 dark:border-slate-700 dark:has-checked:bg-blue-950/60">
                        <input type="radio" name="docplane-color-theme" checked={themeChoice === value} onChange={() => setThemeChoice(value)}
                          className="mt-1 accent-blue-600" aria-label={label} aria-describedby={`docplane-theme-${value}-detail`} />
                        <span className="min-w-0">
                          <span className="flex items-center gap-1.5 font-medium"><Icon className="h-4 w-4 shrink-0" aria-hidden="true" />{label}</span>
                          <span id={`docplane-theme-${value}-detail`} className="block text-xs text-slate-600 dark:text-slate-300">{detail}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">Currently using {isDarkMode ? 'dark' : 'light'} colors.</p>
              </section>
              <section id="docplane-settings-workspace" tabIndex={-1} className={sectionClass} aria-labelledby="docplane-settings-workspace-heading">
                <h2 id="docplane-settings-workspace-heading" className="text-lg font-semibold">Workspace</h2>
                {isMobile ? <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">On a phone, use the menu to open workspace tools. Side-by-side desktop panels don’t apply here.</p> : (
                  <>
                    <p className="mb-3 mt-1 text-sm text-slate-600 dark:text-slate-300">Panel changes apply to this session. Hidden panels reopen at their last width.</p>
                    <label className="flex min-h-10 items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800">
                      <span>Show sidebar</span><input type="checkbox" checked={sidebarVisible} onChange={(event) => setSidebarVisible(event.target.checked)} className="h-4 w-4 accent-blue-600" />
                    </label>
                    <label className="flex min-h-10 items-center justify-between gap-4">
                      <span>Show inspector</span><input type="checkbox" checked={inspectorVisible} onChange={(event) => setInspectorVisible(event.target.checked)} className="h-4 w-4 accent-blue-600" />
                    </label>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <Button variant="secondary" className={focusClass} onClick={resetPanelLayout}>Reset layout</Button>
                      <p className="text-sm text-slate-600 dark:text-slate-300">Restore both default widths and open Pages and Properties.</p>
                    </div>
                  </>
                )}
              </section>
              <section id="docplane-settings-document" tabIndex={-1} className={sectionClass} aria-labelledby="docplane-settings-document-heading">
                <h2 id="docplane-settings-document-heading" className="text-lg font-semibold">Current document</h2>
                {fileName ? <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                  <dt>File</dt><dd className="break-words font-medium">{fileName}</dd>
                  <dt>Page</dt><dd>{currentPage} of {pageCount}</dd>
                  <dt>Zoom</dt><dd>{zoom}%</dd>
                </dl> : <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">No PDF is open.</p>}
              </section>
              <section id="docplane-settings-fonts" tabIndex={-1} className={sectionClass} aria-labelledby="docplane-settings-fonts-heading">
                <LocalFontSettings />
              </section>
              <section id="docplane-settings-evidence" tabIndex={-1} className={sectionClass} aria-labelledby="docplane-settings-evidence-heading">
                <h2 id="docplane-settings-evidence-heading" className="text-lg font-semibold">Document performance</h2>
                <NativeEvidenceSettings />
              </section>
              <section id="docplane-settings-help" tabIndex={-1} className={sectionClass} aria-labelledby="docplane-settings-help-heading">
                <h2 id="docplane-settings-help-heading" className="text-lg font-semibold">Shortcuts &amp; help</h2>
                <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                  <dt><kbd>Ctrl / ⌘ + K</kbd></dt><dd>Open the command palette</dd>
                  <dt><kbd>Ctrl / ⌘ + F</kbd></dt><dd>Find in document</dd>
                  <dt><kbd>Esc</kbd></dt><dd>Close Settings</dd>
                </dl>
                {mockEnabled && <Button data-testid="mock-pdf-btn" variant="secondary" className={`mt-4 ${focusClass}`} disabled={mockLoading} onClick={onOpenMockPdf}>
                  <FlaskConical className="mr-1.5 h-4 w-4" aria-hidden="true" />{mockLoading ? 'Generating…' : 'Open Benchmark PDF'}
                </Button>}
              </section>
            </div>
          </div>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
