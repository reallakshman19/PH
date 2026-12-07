import React from 'react';
import type { ReactNode } from 'react';
import { ChevronLeft } from 'lucide-react';
import {
  Panel,
  Group as PanelGroup,
  Separator as PanelResizeHandle,
  type GroupImperativeHandle,
} from 'react-resizable-panels';
import { useShallow } from 'zustand/react/shallow';
import { isPanelVisible, useEditorStore } from '@/core/editor/store';
import { useSessionStore } from '@/core/session/store';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { PreviewModeBanner } from '@/components/shell/PreviewModeBanner';
import { useCapabilities } from '@/hooks/useCapabilities';
import { useIsMobile } from '@/hooks/useIsMobile';
import { MobileShell } from '@/components/shell/MobileShell';
import { ToastProvider } from '@/components/ui/Toast';
import { FloatingToolbarRestore, ToolbarCommands, ToolbarMenuSurface, ToolbarPresentationProvider } from './ToolbarPresentation';

interface AppShellProps {
  topnav: ReactNode;
  toolbar: ReactNode;
  leftRail: ReactNode;
  sidebar: ReactNode;
  workspace: ReactNode;
  inspector: ReactNode;
  statusbar: ReactNode;
}

function panelSizeChanged(actual: number, wanted: number): boolean {
  return isPanelVisible(actual) !== isPanelVisible(wanted) || Math.abs(actual - wanted) > 0.01;
}

export const AppShell: React.FC<AppShellProps> = (props) => {
  const isMobile = useIsMobile();
  return <ToolbarPresentationProvider mobile={isMobile}><AppShellLayout {...props} isMobile={isMobile} /></ToolbarPresentationProvider>;
};

const AppShellLayout: React.FC<AppShellProps & { isMobile: boolean }> = (props) => {
  const { topnav, toolbar, leftRail, sidebar, workspace, inspector, statusbar, isMobile } = props;
  const { leftPanelWidth, rightPanelWidth, setRightPanelVisible } = useEditorStore(useShallow((state) => ({
    leftPanelWidth: state.leftPanelWidth,
    rightPanelWidth: state.rightPanelWidth,
    setRightPanelVisible: state.setRightPanelVisible,
  })));
  const capabilities = useCapabilities();
  const documentKey = useSessionStore((state) => state.documentKey);
  const fileName = useSessionStore((state) => state.fileName);
  const boundaryResetKey = documentKey ?? fileName ?? '';
  const panelGroupRef = React.useRef<GroupImperativeHandle | null>(null);
  const inspectorCollapsed = !isPanelVisible(rightPanelWidth);
  const sidebarCollapsed = !isPanelVisible(leftPanelWidth);

  const handleLayoutChanged = React.useCallback((layout: Record<string, number>) => {
    const state = useEditorStore.getState();
    if (typeof layout.sidebar === 'number' && panelSizeChanged(layout.sidebar, state.leftPanelWidth)) {
      state.setLeftPanelWidth(layout.sidebar);
    }
    if (typeof layout.inspector === 'number' && panelSizeChanged(layout.inspector, state.rightPanelWidth)) {
      state.setRightPanelWidth(layout.inspector);
    }
  }, []);

  React.useLayoutEffect(() => {
    const group = panelGroupRef.current;
    if (!group) return;
    const current = group.getLayout();
    if (!panelSizeChanged(current.sidebar, leftPanelWidth) && !panelSizeChanged(current.inspector, rightPanelWidth)) return;
    // Apply both sides together. Resizing either side independently can borrow
    // space from the other when both panels are collapsed.
    group.setLayout({
      sidebar: leftPanelWidth,
      workspace: 100 - leftPanelWidth - rightPanelWidth,
      inspector: rightPanelWidth,
    });
  }, [isMobile, leftPanelWidth, rightPanelWidth]);

  if (isMobile) {
    return <MobileShell {...props} />;
  }

  return (
    <div className="flex flex-col h-screen w-full bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 overflow-hidden">
      <ToolbarMenuSurface data-testid="top-nav" className="shrink-0">{topnav}</ToolbarMenuSurface>
      <ToolbarCommands data-testid="toolbar-band" className="shrink-0">{toolbar}</ToolbarCommands>

      <div className="flex-1 flex overflow-hidden">
        <div data-testid="left-rail" className="shrink-0">{leftRail}</div>

        <PanelGroup
          orientation="horizontal"
          groupRef={panelGroupRef}
          resizeTargetMinimumSize={{ coarse: 28, fine: 12 }}
          onLayoutChanged={handleLayoutChanged}
          className="guided-canvas-shell min-w-0 flex-1"
        >
          <Panel
            defaultSize={`${leftPanelWidth}%`}
            minSize="0%"
            maxSize="40%"
            collapsible
            collapsedSize="0%"
            id="sidebar"
            className="flex flex-col bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800"
          >
            <div data-testid="sidebar-panel" className="h-full w-full" inert={sidebarCollapsed}>
              <ErrorBoundary zone="Sidebar" resetKey={boundaryResetKey}>
                {sidebar}
              </ErrorBoundary>
            </div>
          </Panel>

          <PanelResizeHandle className="w-2 shrink-0 bg-slate-200 dark:bg-slate-800 hover:bg-blue-500 dark:hover:bg-blue-500 transition-colors cursor-col-resize" />

          <Panel id="workspace" className="flex min-w-0 flex-col overflow-hidden bg-slate-100 dark:bg-slate-950/50">
            <div data-testid="document-workspace" className="relative h-full w-full flex flex-col">
              <PreviewModeBanner mode={capabilities.mode} />
              <div className="min-h-0 flex-1">
                <ErrorBoundary zone="Document Workspace" resetKey={boundaryResetKey}>
                  {workspace}
                </ErrorBoundary>
              </div>
              <FloatingToolbarRestore />
            </div>
          </Panel>

          <PanelResizeHandle className="w-2 shrink-0 bg-slate-200 dark:bg-slate-800 hover:bg-blue-500 dark:hover:bg-blue-500 transition-colors cursor-col-resize" />

          <Panel
            defaultSize={`${rightPanelWidth}%`}
            minSize="0%"
            maxSize="40%"
            collapsible
            collapsedSize="0%"
            id="inspector"
            className="flex min-w-0 flex-col overflow-hidden bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800"
          >
            <div data-testid="inspector-panel" className="h-full w-full overflow-hidden" inert={inspectorCollapsed}>
              <ErrorBoundary zone="Inspector" resetKey={boundaryResetKey}>
                {inspector}
              </ErrorBoundary>
            </div>
          </Panel>
        </PanelGroup>
        {inspectorCollapsed && (
          <div className="guided-canvas-inspector-toggle flex w-9 shrink-0 justify-center border-l border-slate-200 pt-2 dark:border-slate-800">
            <button
              type="button"
              data-testid="inspector-collapse-btn"
              aria-label="Expand inspector"
              title="Expand inspector"
              className="flex size-8 items-center justify-center rounded hover:bg-slate-200 dark:hover:bg-slate-800"
              onClick={() => setRightPanelVisible(true)}
            >
              <ChevronLeft className="size-4" />
            </button>
          </div>
        )}
      </div>

      <div className="shrink-0"><ToastProvider docked /></div>
      <div data-testid="status-bar" className="shrink-0">{statusbar}</div>
    </div>
  );
};
