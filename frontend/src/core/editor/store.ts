import { create } from 'zustand';
import type {
  ActiveTool,
  ActiveMode,
  EditorState,
  ExistingPdfTextSelection,
  InspectorTab,
  SidebarTab,
} from './types';
import type { CadGridMode, IsoplaneMode } from '@/core/cad-grid/types';
import { normalizeActiveTool } from '@/core/tool-policy/disabledTools';
import { isAnnotationType } from '@/core/annotations/annotationTypes';

export interface EditorActions {
  setActiveTool: (tool: ActiveTool) => void;
  setCloudArcStyle: (style: EditorState['cloudArcStyle']) => void;
  setActiveMode: (mode: ActiveMode) => void;
  setSidebarTab: (tab: SidebarTab) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setLeftPanelWidth: (width: number) => void;
  setRightPanelWidth: (width: number) => void;
  setLeftPanelVisible: (visible: boolean) => void;
  setRightPanelVisible: (visible: boolean) => void;
  resetPanelLayout: () => void;
  setMacroBuilderOpen: (open: boolean) => void;
  setMacroBuilderSource: (source: string | null) => void;
  setMobileDrawerOpen: (open: boolean) => void;
  setMobileSheetOpen: (open: boolean) => void;
  setAnnotationMultiSelect: (enabled: boolean) => void;
  setExistingTextSelection: (selection: ExistingPdfTextSelection | null) => void;
  setCadGridMode: (mode: CadGridMode) => void;
  setCadIsoplane: (isoplane: IsoplaneMode) => void;
  toggleCadGridSnap: () => void;
  setCadGridSnap: (snap: boolean) => void;
  setCadGridSpacing: (spacing: number) => void;
  cycleCadIsoplane: () => void;
  setCadToolsOpen: (open: boolean) => void;
  toggleCadToolsOpen: () => void;
}

const DEFAULT_PANEL_LAYOUT = {
  sidebarTab: 'thumbnails',
  inspectorTab: 'properties',
  leftPanelWidth: 16,
  rightPanelWidth: 18,
  lastLeftPanelWidth: 16,
  lastRightPanelWidth: 18,
} as const;

export function isPanelVisible(width: number): boolean {
  return width > 0.1;
}

export const useEditorStore = create<EditorState & EditorActions>((set) => ({
  activeTool: 'select',
  annotationPlacementVersion: 0,
  cloudArcStyle: 'concave',
  activeMode: 'annotate',
  ...DEFAULT_PANEL_LAYOUT,
  macroBuilderOpen: false,
  macroBuilderSource: null,
  mobileDrawerOpen: false,
  mobileSheetOpen: false,
  annotationMultiSelect: false,
  existingTextSelection: null,
  cadGridMode: 'none',
  cadIsoplane: 'all',
  cadGridSnap: false,
  cadGridSpacing: 20,
  cadToolsOpen: false,
  setActiveTool: (tool) => set((state) => {
    const activeTool = normalizeActiveTool(tool);
    return activeTool === state.activeTool ? state : {
      activeTool,
      ...(activeTool !== 'select' ? { annotationMultiSelect: false } : {}),
      annotationPlacementVersion: state.annotationPlacementVersion + 1,
    };
  }),
  setCloudArcStyle: (cloudArcStyle) => set((state) => cloudArcStyle === state.cloudArcStyle ? state : {
    cloudArcStyle,
    annotationPlacementVersion: state.annotationPlacementVersion + 1,
  }),
  setActiveMode: (activeMode) => set((state) => (
    activeMode !== state.activeMode && isAnnotationType(state.activeTool)
      ? { activeMode, activeTool: 'select', annotationMultiSelect: false, annotationPlacementVersion: state.annotationPlacementVersion + 1 }
      : { activeMode, ...(activeMode !== state.activeMode ? { annotationMultiSelect: false } : {}) }
  )),
  setSidebarTab: (sidebarTab) => set({ sidebarTab }),
  setInspectorTab: (inspectorTab) => set({ inspectorTab }),
  setLeftPanelWidth: (width) => set((state) => isPanelVisible(width)
    ? { leftPanelWidth: width, lastLeftPanelWidth: width }
    : { leftPanelWidth: 0, lastLeftPanelWidth: isPanelVisible(state.leftPanelWidth) ? state.leftPanelWidth : state.lastLeftPanelWidth }),
  setRightPanelWidth: (width) => set((state) => isPanelVisible(width)
    ? { rightPanelWidth: width, lastRightPanelWidth: width }
    : { rightPanelWidth: 0, lastRightPanelWidth: isPanelVisible(state.rightPanelWidth) ? state.rightPanelWidth : state.lastRightPanelWidth }),
  setLeftPanelVisible: (visible) => set((state) => {
    if (visible === isPanelVisible(state.leftPanelWidth)) return state;
    return visible
      ? { leftPanelWidth: state.lastLeftPanelWidth }
      : { leftPanelWidth: 0, lastLeftPanelWidth: state.leftPanelWidth };
  }),
  setRightPanelVisible: (visible) => set((state) => {
    if (visible === isPanelVisible(state.rightPanelWidth)) return state;
    return visible
      ? { rightPanelWidth: state.lastRightPanelWidth }
      : { rightPanelWidth: 0, lastRightPanelWidth: state.rightPanelWidth };
  }),
  resetPanelLayout: () => set(DEFAULT_PANEL_LAYOUT),
  setMacroBuilderOpen: (macroBuilderOpen) => set({ macroBuilderOpen }),
  setMacroBuilderSource: (macroBuilderSource) => set({ macroBuilderSource }),
  setMobileDrawerOpen: (mobileDrawerOpen) => set({ mobileDrawerOpen }),
  setMobileSheetOpen: (mobileSheetOpen) => set({ mobileSheetOpen }),
  setAnnotationMultiSelect: (annotationMultiSelect) => set({ annotationMultiSelect }),
  setExistingTextSelection: (existingTextSelection) => set({ existingTextSelection }),
  setCadGridMode: (cadGridMode) => set({ cadGridMode }),
  setCadIsoplane: (cadIsoplane) => set({ cadIsoplane }),
  toggleCadGridSnap: () => set((state) => ({ cadGridSnap: !state.cadGridSnap })),
  setCadGridSnap: (cadGridSnap) => set({ cadGridSnap }),
  setCadGridSpacing: (cadGridSpacing) => set({ cadGridSpacing: Math.max(5, cadGridSpacing) }),
  cycleCadIsoplane: () => set((state) => {
    const cycle: IsoplaneMode[] = ['all', 'top', 'right', 'left'];
    const nextIdx = (cycle.indexOf(state.cadIsoplane) + 1) % cycle.length;
    return { cadIsoplane: cycle[nextIdx] };
  }),
  setCadToolsOpen: (cadToolsOpen) => set({ cadToolsOpen }),
  toggleCadToolsOpen: () => set((state) => ({ cadToolsOpen: !state.cadToolsOpen })),
}));
