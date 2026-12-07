import { useActiveStandaloneCad } from '@/core/engineering-canvas/standaloneDocument';
import { stepStandaloneV3, useStandaloneV3History } from '@/core/engineering-v3/standaloneLive';
import { APP_BRAND } from '../../core/appBrand';
import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { SettingsPanel } from './SettingsPanel';
import { ToolbarOptionsButton } from './ToolbarPresentation';
import { CommandPalette } from './CommandPalette';
import { Tooltip } from '@/components/ui/Tooltip';
import {
  Moon, Search, Settings, Sun, FolderOpen, Highlighter, Menu, Command,
  MousePointer2, PenTool, Type, Layers, Sparkles, Undo2, Redo2, Minus, Plus, DraftingCompass,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { useHistoryStore } from '@/core/document-history/store';
import { applyRedo, applyUndo } from '@/core/document-history/transactions';
import type { ActiveMode } from '@/core/editor/types';
import { useDarkMode } from '@/hooks/useDarkMode';
import { QuickDocumentFind } from '@/components/sidebar/QuickDocumentFind';
import { MobileSheet } from '@/components/shell/MobileSheet';
import { useSessionStore } from '@/core/session/store';
import { useEditorStore } from '@/core/editor/store';
import { useCapabilities } from '@/hooks/useCapabilities';
import { useIsMobile } from '@/hooks/useIsMobile';
import { isMockEnabled } from '@/core/mock/isMockEnabled';
import { useMockPdf } from '@/hooks/useMockPdf';

const SearchResults = React.lazy(() => import('@/components/sidebar/SearchPanel')
  .then(({ SearchPanel }) => ({ default: SearchPanel })));

const brandIconUrl = `${import.meta.env.BASE_URL}docplane-icon.png`;

function BrandIcon() {
  return <img data-testid="docspace-brand-icon" src={brandIconUrl} width={34} height={34}
    alt="" className="shrink-0" />;
}

export const TopNav: React.FC = () => {
  const { isDarkMode, toggleDarkMode } = useDarkMode();
  const { fileName, isDirty, viewState, setZoom } = useSessionStore(useShallow((state) => ({
    fileName: state.fileName,
    isDirty: state.isDirty,
    viewState: state.viewState,
    setZoom: state.setZoom,
  })));
  const {
    setSidebarTab,
    setLeftPanelVisible,
    mobileDrawerOpen,
    setMobileDrawerOpen,
    activeMode,
    setActiveMode,
    setMacroBuilderOpen,
  } = useEditorStore(useShallow((state) => ({
    setSidebarTab: state.setSidebarTab,
    setLeftPanelVisible: state.setLeftPanelVisible,
    mobileDrawerOpen: state.mobileDrawerOpen,
    setMobileDrawerOpen: state.setMobileDrawerOpen,
    activeMode: state.activeMode,
    setActiveMode: state.setActiveMode,
    setMacroBuilderOpen: state.setMacroBuilderOpen,
  })));
  const { documentUndoStack, documentRedoStack } = useHistoryStore(useShallow((state) => ({
    documentUndoStack: state.undoStack,
    documentRedoStack: state.redoStack,
  })));
  const { documentMeta, undoWriter, redoWriter, writerUndoStack, writerRedoStack } = useWriterV2Store(useShallow((state) => ({
    documentMeta: state.documentMeta,
    undoWriter: state.undoWriter,
    redoWriter: state.redoWriter,
    writerUndoStack: state.undoStack,
    writerRedoStack: state.redoStack,
  })));
  const useLocalWriterHistory =
    activeMode === 'write' && documentMeta?.mode === 'blankDocument';
  const cadSheet = useActiveStandaloneCad();
  const canvasHistory = useStandaloneV3History();
  const canUndo = cadSheet ? Boolean(canvasHistory?.past.length) : useLocalWriterHistory
    ? writerUndoStack.length > 0
    : documentUndoStack.length > 0;
  const canRedo = cadSheet ? Boolean(canvasHistory?.future.length) : useLocalWriterHistory
    ? writerRedoStack.length > 0
    : documentRedoStack.length > 0;
  const handleUndo = () => {
    if (cadSheet) { stepStandaloneV3(cadSheet, 'undo'); return; }
    if (useLocalWriterHistory) {
      undoWriter();
      return;
    }
    void applyUndo();
  };
  const handleRedo = () => {
    if (cadSheet) { stepStandaloneV3(cadSheet, 'redo'); return; }
    if (useLocalWriterHistory) {
      redoWriter();
      return;
    }
    void applyRedo();
  };

  const ZOOM_STEPS = [25, 50, 75, 100, 125, 150, 200, 300, 400];

  const handleZoomOut = () => {
    const next = [...ZOOM_STEPS].reverse().find((s) => s < viewState.zoom) ?? 25;
    setZoom(next);
  };

  const handleZoomIn = () => {
    const next = ZOOM_STEPS.find((s) => s > viewState.zoom) ?? 400;
    setZoom(next);
  };

  const MODES: Array<{ id: ActiveMode; icon: React.ComponentType<{ className?: string }>; label: string; ai?: boolean }> = [
    { id: 'file',     icon: FolderOpen,    label: 'File' },
    { id: 'view',     icon: MousePointer2, label: 'View' },
    { id: 'annotate', icon: Highlighter,   label: 'Annotate' },
    { id: 'draw',     icon: PenTool,       label: 'Draw' },
    { id: 'write',    icon: Type,          label: 'Write' },
    { id: 'organize', icon: Layers,        label: 'Organize' },
    { id: 'engg',     icon: DraftingCompass, label: 'Engg' },
    { id: 'generate', icon: Sparkles,      label: 'Automate', ai: true },
  ];
  const capabilities = useCapabilities();
  const isMobile = useIsMobile();
  const mockEnabled = isMockEnabled(window.location.hostname);
  const { openMockPdf, loading: mockLoading } = useMockPdf();

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileFindOpen, setMobileFindOpen] = useState(false);
  const [mobileResultsOpen, setMobileResultsOpen] = useState(false);
  const findInput = useRef<HTMLInputElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (mobileFindOpen && isMobile) findInput.current?.focus();
  }, [isMobile, mobileFindOpen]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k'
        && !document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]:not([aria-hidden="true"])')) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f'
        && (isMobile || findInput.current) && !document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]:not([aria-hidden="true"])')) {
        e.preventDefault();
        if (isMobile) setMobileFindOpen(true);
        findInput.current?.focus();
        findInput.current?.select();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [isMobile]);

  React.useEffect(() => {
    if (fileName) {
      document.title = `${isDirty ? '* ' : ''}${fileName} - ${APP_BRAND}`;
      return;
    }
    document.title = APP_BRAND;
  }, [fileName, isDirty]);

  const openFindResults = () => {
    if (isMobile) {
      setMobileDrawerOpen(false);
      useEditorStore.getState().setMobileSheetOpen(false);
      setMobileResultsOpen(true);
      return;
    }
    setSidebarTab('search');
    setLeftPanelVisible(true);
  };

  const displayName = fileName
    ? fileName.length > 38 ? `${fileName.slice(0, 37)}…` : fileName
    : null;

  const openFind = () => {
    if (isMobile) setMobileFindOpen(true);
    else {
      findInput.current?.focus();
      findInput.current?.select();
    }
  };
  const openAutomate = (studio = false) => {
    setPaletteOpen(false);
    setActiveMode('generate');
    setSidebarTab('macros');
    setLeftPanelVisible(true);
    if (studio) setMacroBuilderOpen(true);
  };
  const shellOverlays = (
    <>
      {settingsOpen && (
        <SettingsPanel
          isMobile={isMobile}
          onClose={() => setSettingsOpen(false)}
          fallbackFocus={settingsTrigger}
          mockEnabled={mockEnabled}
          mockLoading={mockLoading}
          onOpenMockPdf={() => {
            setSettingsOpen(false);
            void openMockPdf();
          }}
        />
      )}
      {paletteOpen && (
        <CommandPalette
          onClose={() => setPaletteOpen(false)}
          onToggleTheme={toggleDarkMode}
          canOpenAutomate={capabilities.canUseClientMacros}
          onOpenAutomate={() => openAutomate()}
          onOpenMacroStudio={() => openAutomate(true)}
          onFindDocument={openFind}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}
    </>
  );

  if (isMobile) {
    return (
      <>
      <div className="flex items-center justify-between h-12 px-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0">
        {/* Logo */}
        <a
          href="#"
          aria-label={APP_BRAND}
          className="flex items-center gap-2 shrink-0 no-underline"
          onClick={(e) => e.preventDefault()}
        >
          <BrandIcon />
        </a>

        {/* File chip */}
        {displayName ? (
          <div className="flex items-center gap-1.5 px-2.5 py-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md cursor-default max-w-[min(180px,26vw)] min-w-0">
            {isDirty && (
              <span className="w-1.5 h-1.5 rounded-full bg-blue-500 shrink-0" />
            )}
            <span
              className="text-[12px] font-medium text-slate-800 dark:text-slate-200 overflow-hidden text-ellipsis whitespace-nowrap"
              title={fileName ?? ''}
            >
              {fileName && fileName.length > 20 ? `${fileName.slice(0, 19)}…` : fileName}
            </span>
          </div>
        ) : (
          <span className="text-sm font-bold text-slate-900 dark:text-slate-100 tracking-tight">
            {APP_BRAND}
          </span>
        )}

        {/* Right side: Hamburger */}
        <div className="flex items-center gap-1">
          <Button
            type="button"
            aria-label="Find in document"
            data-toolbar-fallback-focus
            aria-expanded={mobileFindOpen}
            variant="ghost"
            size="icon"
            className="min-h-[44px] min-w-[44px]"
            onClick={() => setMobileFindOpen((open) => !open)}
          >
            <Search className="h-5 w-5" />
          </Button>
          <Button type="button" aria-label="Open Command Palette" aria-haspopup="dialog"
            aria-expanded={paletteOpen} variant="ghost" size="icon"
            className="min-h-[44px] min-w-[44px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
            onClick={() => setPaletteOpen(true)}>
            <Command className="h-5 w-5" aria-hidden="true" />
          </Button>
          <Button ref={settingsTrigger} type="button" aria-label="Settings" aria-haspopup="dialog"
            aria-expanded={settingsOpen} variant="ghost" size="icon"
            className="min-h-[44px] min-w-[44px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
            onClick={() => setSettingsOpen(true)}>
            <Settings className="h-5 w-5" aria-hidden="true" />
          </Button>
          {/* Hamburger Menu Button */}
          <Button
            data-testid="mobile-hamburger"
            variant="ghost"
            size="icon"
            onClick={() => setMobileDrawerOpen(!mobileDrawerOpen)}
            className="min-h-[44px] min-w-[44px]"
          >
            <Menu className="w-5 h-5 text-slate-600 dark:text-slate-300" />
          </Button>
        </div>
      </div>
      {mobileFindOpen && <div className="border-b px-2 py-1 bg-white dark:bg-slate-900 dark:border-slate-800">
        <QuickDocumentFind inputRef={findInput} onResults={openFindResults} onEscape={() => setMobileFindOpen(false)} />
      </div>}
      {mobileResultsOpen && (
        <MobileSheet title="Search results" isOpen onClose={() => setMobileResultsOpen(false)}>
          <React.Suspense fallback={<p>Opening search results…</p>}>
            <SearchResults onJump={() => setMobileResultsOpen(false)} />
          </React.Suspense>
        </MobileSheet>
      )}
      {shellOverlays}
      </>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-1 lg:h-[48px] lg:flex-nowrap lg:py-0 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0 select-none">
        {/* Left: Logo & Modes Tab Group */}
        <div className="flex items-center gap-2 lg:gap-4 shrink-0">
          <a
            href="#"
            aria-label={APP_BRAND}
            className="flex items-center gap-2 no-underline"
            onClick={(e) => e.preventDefault()}
          >
            <BrandIcon />
            <span className="text-[14px] font-bold text-slate-900 dark:text-slate-100 tracking-tight hidden lg:block">
              {APP_BRAND}
            </span>
          </a>

          {/* Mode tab group */}
          <div className="flex items-center gap-px bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 rounded-xl p-[2px] shrink-0">
            {MODES.map(({ id, icon: Icon, label, ai }) => {
              const isActive = activeMode === id;
              return (
                <button
                  key={id}
                  role="tab"
                  title={label}
                  aria-label={label}
                  aria-selected={isActive}
                  onClick={() => {
                    setActiveMode(id);
                    if (id === 'generate') {
                      setSidebarTab('macros');
                      setLeftPanelVisible(true);
                    }
                  }}
                  className={[
                    'flex items-center gap-1.5 px-1.5 lg:px-[10px] py-1 rounded-[8px] text-[11.5px] font-[500] whitespace-nowrap transition-all select-none border-none cursor-pointer bg-transparent',
                    isActive
                      ? ai
                        ? 'bg-white dark:bg-slate-800 text-purple-600 dark:text-purple-400 shadow-sm'
                        : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                      : ai
                        ? 'text-slate-500 dark:text-slate-400 hover:text-purple-500 hover:bg-slate-100 dark:hover:bg-slate-850/50'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-850/50',
                  ].join(' ')}
                >
                  <Icon className="w-[12.5px] h-[12.5px] shrink-0" />
                  <span className="hidden min-[1440px]:inline">{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Middle: File Info & Search Bar */}
        <div className="order-last flex min-w-0 basis-full items-center justify-center gap-2 lg:order-none lg:max-w-[450px] lg:flex-1">
          {/* File chip */}
          {displayName && (
            <div className="items-center gap-1 px-2 py-0.5 bg-slate-100 dark:bg-slate-800/80 border border-slate-200/60 dark:border-slate-700 rounded-md cursor-default hidden min-[1440px]:flex min-w-0 shrink overflow-hidden max-w-[112px]">
              {isDirty && (
                <span className="w-1 h-1 rounded-full bg-blue-500 shrink-0" />
              )}
              <span
                className="text-[11px] font-[450] text-slate-700 dark:text-slate-300 overflow-hidden text-ellipsis whitespace-nowrap"
                title={fileName ?? ''}
              >
                {displayName}
              </span>
            </div>
          )}

          <QuickDocumentFind inputRef={findInput} onResults={openFindResults} />
        </div>

        {/* Right: Undo/Redo, Zoom & Action Controls */}
        <div className="flex items-center gap-1 lg:gap-1.5 shrink-0">
          {/* Undo / Redo */}
          <div className="flex items-center border border-slate-200/80 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 rounded-lg p-[1px]">
            <button
              onClick={handleUndo}
              disabled={!canUndo}
              title="Undo"
              className="flex items-center justify-center h-6 w-7 rounded-md text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer border-none bg-transparent"
            >
              <Undo2 className="w-[13px] h-[13px]" />
            </button>
            <button
              onClick={handleRedo}
              disabled={!canRedo}
              title="Redo"
              className="flex items-center justify-center h-6 w-7 rounded-md text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer border-none bg-transparent"
            >
              <Redo2 className="w-[13px] h-[13px]" />
            </button>
          </div>

          {/* Zoom controls */}
          <div className="flex items-center border border-slate-200/80 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 rounded-lg p-[1px]">
            <button
              onClick={handleZoomOut}
              disabled={viewState.zoom <= 25}
              aria-label="Zoom out"
              className="flex items-center justify-center h-6 w-6 rounded-md text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer border-none bg-transparent"
            >
              <Minus className="w-[11px] h-[11px]" />
            </button>
            <span className="flex items-center justify-center h-6 px-1.5 font-mono text-[10px] font-medium text-slate-600 dark:text-slate-400 select-none">
              {viewState.zoom}%
            </span>
            <button
              onClick={handleZoomIn}
              disabled={viewState.zoom >= 400}
              aria-label="Zoom in"
              className="flex items-center justify-center h-6 w-6 rounded-md text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer border-none bg-transparent"
            >
              <Plus className="w-[11px] h-[11px]" />
            </button>
          </div>

          <div className="w-px h-4 bg-slate-200 dark:bg-slate-800 mx-0.5 shrink-0" />

          <Tooltip content={isDarkMode ? 'Switch to light theme' : 'Switch to dark theme'}>
            <Button data-testid="theme-toggle" variant="ghost" size="icon" aria-label={isDarkMode ? 'Switch to light theme' : 'Switch to dark theme'}
              className="relative z-10 h-7 w-7 text-slate-600 dark:text-slate-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600" onClick={toggleDarkMode}>
              {isDarkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </Button>
          </Tooltip>
          <Tooltip content="Open Command Palette (Ctrl+K)">
            <Button variant="ghost" size="icon" aria-label="Open Command Palette" className="h-7 w-7" onClick={() => setPaletteOpen(true)}>
              <Search className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>
          <ToolbarOptionsButton />
          <Tooltip content="Open settings">
            <Button ref={settingsTrigger} variant="ghost" size="icon" aria-label="Settings" aria-haspopup="dialog" aria-expanded={settingsOpen} className="h-7 w-7 text-slate-600 dark:text-slate-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600" onClick={() => setSettingsOpen(true)}>
              <Settings className="w-3.5 h-3.5" />
            </Button>
          </Tooltip>
        </div>
      </div>

      {shellOverlays}
    </>
  );
};
