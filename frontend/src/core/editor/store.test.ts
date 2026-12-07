import { beforeEach, describe, expect, it } from 'vitest';
import { useEditorStore } from './store';
import { resetInteractionState } from './resetInteraction';
import { useAnnotationStore } from '@/core/annotations/store';
import { useCalloutStore } from '@/core/callout/store';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';

describe('core/editor/store & resetInteractionState', () => {
  beforeEach(() => {
    useEditorStore.getState().resetPanelLayout();
    useEditorStore.setState({
      activeTool: 'select',
      activeMode: 'annotate',
      sidebarTab: 'thumbnails',
      inspectorTab: 'properties',
      leftPanelWidth: 20,
      rightPanelWidth: 18,
      macroBuilderOpen: false,
      macroBuilderSource: null,
      mobileDrawerOpen: false,
      mobileSheetOpen: false,
      existingTextSelection: null,
      cadGridMode: 'none',
      cadIsoplane: 'all',
      cadGridSnap: false,
      cadGridSpacing: 20,
      cadToolsOpen: false,
    });
  });

  it('updates editor layout, CAD grid, and isoplane cycling with minimum spacing clamp', () => {
    const store = useEditorStore.getState();
    store.setActiveMode('write');
    store.setSidebarTab('ocr');
    store.setInspectorTab('style');
    store.setLeftPanelWidth(25);
    store.setRightPanelWidth(22);
    store.setMacroBuilderOpen(true);
    store.setMacroBuilderSource('ribbon');
    store.setMobileDrawerOpen(true);
    store.setMobileSheetOpen(true);
    store.setCadGridMode('ortho');
    store.toggleCadGridSnap();
    store.setCadGridSpacing(1);
    store.toggleCadToolsOpen();
    store.cycleCadIsoplane();

    const next = useEditorStore.getState();
    expect(next.activeMode).toBe('write');
    expect(next.sidebarTab).toBe('ocr');
    expect(next.inspectorTab).toBe('style');
    expect(next.leftPanelWidth).toBe(25);
    expect(next.rightPanelWidth).toBe(22);
    expect(next.macroBuilderOpen).toBe(true);
    expect(next.macroBuilderSource).toBe('ribbon');
    expect(next.mobileDrawerOpen).toBe(true);
    expect(next.mobileSheetOpen).toBe(true);
    expect(next.cadGridMode).toBe('ortho');
    expect(next.cadGridSnap).toBe(true);
    expect(next.cadGridSpacing).toBe(5);
    expect(next.cadToolsOpen).toBe(true);
    expect(next.cadIsoplane).toBe('top');

    next.setCadIsoplane('left');
    useEditorStore.getState().cycleCadIsoplane();
    expect(useEditorStore.getState().cadIsoplane).toBe('all');
    useEditorStore.getState().setCadGridSnap(false);
    useEditorStore.getState().setCadToolsOpen(false);
    expect(useEditorStore.getState().cadGridSnap).toBe(false);
    expect(useEditorStore.getState().cadToolsOpen).toBe(false);
  });

  it('restores each side to its own last width without changing its selected tab', () => {
    const store = useEditorStore.getState();
    store.setLeftPanelWidth(28);
    store.setRightPanelWidth(32);
    store.setSidebarTab('ocr');
    store.setInspectorTab('style');
    store.setLeftPanelVisible(false);
    store.setRightPanelWidth(0); // Existing Inspector close control
    store.setLeftPanelVisible(false);
    expect(useEditorStore.getState()).toMatchObject({ leftPanelWidth: 0, rightPanelWidth: 0 });

    store.setLeftPanelVisible(true);
    expect(useEditorStore.getState()).toMatchObject({ leftPanelWidth: 28, rightPanelWidth: 0 });
    store.setRightPanelVisible(true);
    expect(useEditorStore.getState()).toMatchObject({
      leftPanelWidth: 28, rightPanelWidth: 32, sidebarTab: 'ocr', inspectorTab: 'style',
    });
  });

  it('resets both collapsed panels to true defaults without changing tools or mobile drawers', () => {
    const store = useEditorStore.getState();
    store.setLeftPanelWidth(26);
    store.setRightPanelWidth(31);
    store.setSidebarTab('ocr');
    store.setInspectorTab('style');
    store.setActiveMode('write');
    store.setMobileDrawerOpen(true);
    store.setLeftPanelVisible(false);
    store.setRightPanelVisible(false);

    store.resetPanelLayout();
    expect(useEditorStore.getState()).toMatchObject({
      leftPanelWidth: 16, rightPanelWidth: 18, sidebarTab: 'thumbnails', inspectorTab: 'properties',
      activeMode: 'write', mobileDrawerOpen: true,
    });
    store.setLeftPanelVisible(false);
    store.setRightPanelVisible(false);
    store.setLeftPanelVisible(true);
    store.setRightPanelVisible(true);
    expect(useEditorStore.getState()).toMatchObject({ leftPanelWidth: 16, rightPanelWidth: 18 });
  });

  it('resetInteractionState clears active tools and selections across all stores', () => {
    useEditorStore.getState().setActiveTool('highlight');
    useAnnotationStore.setState({ selectedAnnotationIds: ['a1'], activeAnnotationId: 'a1' });
    useCalloutStore.setState({ activeTool: 'ocr-region', selectedIds: ['c1'], activeId: 'c1' });
    useWriterV2Store.setState({ activeWriterTool: 'richTextBox', selectedIds: ['w1'], activeId: 'w1' });

    resetInteractionState();

    expect(useEditorStore.getState().activeTool).toBe('select');
    expect(useAnnotationStore.getState().selectedAnnotationIds).toEqual([]);
    expect(useAnnotationStore.getState().activeAnnotationId).toBeNull();
    expect(useCalloutStore.getState().activeTool).toBe('select');
    expect(useCalloutStore.getState().selectedIds).toEqual([]);
    expect(useWriterV2Store.getState().activeWriterTool).toBe('select');
    expect(useWriterV2Store.getState().selectedIds).toEqual([]);
  });
});
