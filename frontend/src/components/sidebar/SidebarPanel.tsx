import React, { useEffect, useState, Suspense } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditorStore } from '@/core/editor/store';
import { AutomateSidebar } from '@/components/sidebar/AutomateSidebar';
import OcrPanelWriterConnected from '@/components/ocr/OcrPanelWriterConnected';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { openOcrSourceRegions } from '@/core/cad-modeling/takeoffPresentation';
import { Button } from '@/components/ui/Button';
import { useIsMobile } from '@/hooks/useIsMobile';

import { dismissSourceRegionOcr, useSourceRegionOcrRequest } from '@/core/ocr/sourceRegionOcrRequest';
import { isDocumentMutationOwnerCurrent } from '@/core/session/mutationOwner';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';

const GuidedRegionOcr = React.lazy(async () => ({
  default:(await import('@/components/workspace/GuidedRegionOcr')).GuidedRegionOcr,
}));

const OcrPanelConnected: React.FC = () => {
  const request=useSourceRegionOcrRequest(state=>state.request);
  useSessionStore(useShallow(state=>[getDocumentSessionGeneration(),state.workingBytes,state.activeRevisionId,state.pageGraph]));
  const current=request && isDocumentMutationOwnerCurrent(request.owner);
  useEffect(()=>{
    if(request&&!current)dismissSourceRegionOcr(request.id);
  },[request,current]);
  return current ? <Suspense fallback={<p role="status">Loading source region OCR…</p>}>
    <GuidedRegionOcr key={request.id} {...request} backLabel="Back to OCR tools"
      onBack={()=>dismissSourceRegionOcr(request.id)} />
  </Suspense> : <OcrPanelWriterConnected onOpenSourceRegions={openOcrSourceRegions} />;
};

const ThumbnailSidebar = React.lazy(() => import('./panels/ThumbnailSidebar'));
const BookmarksSidebar = React.lazy(() => import('./panels/BookmarksSidebar'));
const CommentsSidebar = React.lazy(() =>
  import('@/components/sidebar/CommentsSidebar').then((module) => ({
    default: module.CommentsSidebar,
  })),
);
const SearchPanel = React.lazy(() =>
  import('@/components/sidebar/SearchPanel').then((module) => ({
    default: module.SearchPanel,
  })),
);

export const SidebarPanel: React.FC = () => {
  const { sidebarTab, leftPanelWidth, setLeftPanelWidth } = useEditorStore(useShallow((state) => ({
    sidebarTab: state.sidebarTab,
    leftPanelWidth: state.leftPanelWidth,
    setLeftPanelWidth: state.setLeftPanelWidth,
  })));
  const [previousWidth, setPreviousWidth] = useState(16);
  const hasPdf = useSessionStore((state) => Boolean(state.workingBytes));
  const isMobile = useIsMobile();
  const compactPagesHeader = sidebarTab === 'thumbnails' && hasPdf;

  const isCollapsed = leftPanelWidth <= 0.1;

  const toggleCollapse = () => {
    if (isCollapsed) {
      setLeftPanelWidth(previousWidth < 10 ? 20 : previousWidth);
    } else {
      setPreviousWidth(leftPanelWidth);
      setLeftPanelWidth(0);
    }
  };

  const getPanelTitle = () => {
    switch (sidebarTab) {
      case 'thumbnails': return 'Pages';
      case 'bookmarks':  return 'Bookmarks';
      case 'comments':   return 'Comments';
      case 'search':     return 'Search';
      case 'macros':     return 'Automate';
      case 'ocr':        return 'OCR';
      default:           return 'Panel';
    }
  };

  if (isCollapsed && !isMobile) {
    return (
      <div className="absolute top-4 left-4 z-10" style={{ transform: 'translateX(3rem)' }}>
        <Button
          data-testid="sidebar-collapse-btn"
          aria-label="Expand left pane"
          variant="secondary"
          size="icon"
          onClick={toggleCollapse}
          className="shadow-md rounded-full h-8 w-8"
        >
          <ChevronRight className="w-4 h-4" />
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-slate-50 dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800">
      {!compactPagesHeader && <div className="flex items-center justify-between px-3 py-1 border-b border-slate-200 dark:border-slate-800 shrink-0">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300">
          {getPanelTitle()}
        </h2>
        <Button
          data-testid="sidebar-collapse-btn"
          aria-label="Collapse left pane"
          variant="ghost"
          size="icon"
          className="h-6 w-6 -mr-2"
          onClick={toggleCollapse}
        >
          <ChevronLeft className="w-4 h-4" />
        </Button>
      </div>}

      <div className="min-h-0 flex-1 overflow-auto relative flex flex-col">
        <Suspense fallback={<div className="p-4 text-sm text-slate-500">Loading...</div>}>
          {sidebarTab === 'thumbnails' && <ThumbnailSidebar onCollapse={isMobile ? undefined : toggleCollapse} />}
          {sidebarTab === 'bookmarks' && <BookmarksSidebar />}
          {sidebarTab === 'comments' && <CommentsSidebar />}
          {sidebarTab === 'search' && <SearchPanel />}
        </Suspense>
        {sidebarTab === 'macros' && <AutomateSidebar />}
        {sidebarTab === 'ocr' && <OcrPanelConnected />}
      </div>
    </div>
  );
};
