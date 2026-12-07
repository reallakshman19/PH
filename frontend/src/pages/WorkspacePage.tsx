import React from 'react';
import { AppShell } from '@/components/shell/AppShell';
import { TopNav } from '@/components/shell/TopNav';
import { ModeBar } from '@/components/shell/ModeBar';
import { CtxBar } from '@/components/shell/CtxBar';
import { LeftRail } from '@/components/shell/LeftRail';
import { SidebarPanel } from '@/components/sidebar/SidebarPanel';
import { DocumentSearchController } from '@/components/sidebar/DocumentSearchController';
import { DocumentWorkspace } from '@/components/workspace/DocumentWorkspace';
import { InspectorPanel } from '@/components/inspector/InspectorPanel';
import { StatusBar } from '@/components/shell/StatusBar';
import { GlobalCommandBridge } from '@/components/shell/GlobalCommandBridge';
import { DeletePagesDialog } from '@/components/dialogs/DeletePagesDialog';
import { MacroBuilderDrawer } from '@/components/macro/MacroBuilderDrawer';
import { useCapabilities } from '@/hooks/useCapabilities';
import { useEditorStore } from '@/core/editor/store';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { loadAnnotationToolPreferences } from '@/core/annotations/toolPreferences';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { WriterRibbon } from '@/components/writer-v2/WriterRibbon';
import { WriterAutosaveController } from '@/components/writer-v2/WriterAutosaveController';
import { WriterRecoveryBanner } from '@/components/writer-v2/WriterRecoveryBanner';
import { WriterToolsHub } from '@/components/writer-v2/WriterToolsHub';
import { WriterBlankDocumentCanvas } from '@/components/writer-v2/WriterBlankDocumentCanvas';

import { useActiveStandaloneCad } from '@/core/engineering-canvas/standaloneDocument';
import { StandaloneCadWorkspace } from '@/components/cad/StandaloneCadWorkspace';
import { EnggToolsProvider } from '@/components/shell/EnggTools';
const FindReplaceDialog = React.lazy(() => import('@/components/dialogs/FindReplaceDialog')
  .then(module => ({ default: module.FindReplaceDialog })));

export const WorkspacePage: React.FC = () => {
  const capabilities = useCapabilities();
  const activeMode = useEditorStore((state) => state.activeMode);
  const viewState = useSessionStore((state) => state.viewState);
  const documentGeneration = useSessionStore(getDocumentSessionGeneration);
  const [findReplace, setFindReplace] = React.useState<{ generation: number; open: boolean } | null>(null);
  const documentMeta = useWriterV2Store((state) => state.documentMeta);
  const toolsHubOpen = useWriterV2Store((state) => state.toolsHubOpen);
  const standaloneCad=useActiveStandaloneCad();
  const isBlankDocument = documentMeta?.mode === 'blankDocument';

  React.useLayoutEffect(() => {
    void loadAnnotationToolPreferences();
  }, []);
  React.useLayoutEffect(() => {
    useEditorStore.getState().setActiveTool('select');
  }, [documentGeneration]);

  return (
    <EnggToolsProvider>
      <DocumentSearchController />
      <AppShell
        topnav={<TopNav />}
        toolbar={
          <>
            <ModeBar />
            <CtxBar />
            {/* Keep ribbon always mounted so its height never causes a layout shift. */}
            <div style={{ display: activeMode === 'write' ? undefined : 'none' }}>
              <WriterRibbon visible={activeMode === 'write'} />
            </div>
          </>
        }
        leftRail={<LeftRail />}
        sidebar={<SidebarPanel />}
        workspace={
          standaloneCad ? <StandaloneCadWorkspace key={documentGeneration+':'+standaloneCad.id} sheet={standaloneCad}/> : isBlankDocument ? (
            <WriterBlankDocumentCanvas
              documentMeta={documentMeta}
              scale={viewState.zoom / 100}
            />
          ) : (
            <DocumentWorkspace />
          )
        }
        inspector={<InspectorPanel onFindReplace={() => setFindReplace({ generation: documentGeneration, open: true })} />}
        statusbar={<StatusBar />}
      />
      {activeMode === 'write' && toolsHubOpen && <WriterToolsHub />}
      {capabilities.canUseClientMacros && <MacroBuilderDrawer />}
      <GlobalCommandBridge />
      <DeletePagesDialog />
      {findReplace?.generation === documentGeneration && <React.Suspense fallback={null}>
        <FindReplaceDialog isOpen={findReplace.open}
          onClose={() => setFindReplace({ generation: documentGeneration, open: false })} />
      </React.Suspense>}
      <WriterAutosaveController />
      <WriterRecoveryBanner />
    </EnggToolsProvider>
  );
};
