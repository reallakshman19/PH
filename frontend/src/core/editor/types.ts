import type { AnnotationType } from '@/core/annotations/annotationTypes';
import type { CloudArcStyle } from '@/core/annotations/cloudArcGeometry';
import type { PageId } from '@/core/pages/types';
import type { CadGridMode, IsoplaneMode } from '@/core/cad-grid/types';

export type ActiveMode = 'file' | 'view' | 'annotate' | 'draw' | 'write' | 'organize' | 'engg' | 'generate';

export type ActiveTool = 'select' | 'hand' | AnnotationType;

export type SidebarTab =
  | 'thumbnails'
  | 'bookmarks'
  | 'comments'
  | 'search'
  | 'macros'
  | 'ocr'
  | 'redaction';

export type InspectorTab = 'properties' | 'text' | 'style' | 'history' | 'review' | 'redaction' | 'compliance';
export type RibbonTab = 'file' | 'organize' | 'annotate' | 'macro' | 'view';

export interface ExistingPdfTextSelection {
  nativeSpan?: import('@/core/existing-text/types').ExistingTextSpan;
  revisionId: string;
  pageId: PageId;
  sourceIndex: number;
}

export interface EditorState {
  activeTool: ActiveTool;
  annotationPlacementVersion: number;
  cloudArcStyle: CloudArcStyle;
  activeMode: ActiveMode;
  sidebarTab: SidebarTab;
  inspectorTab: InspectorTab;
  leftPanelWidth: number;
  rightPanelWidth: number;
  lastLeftPanelWidth: number;
  lastRightPanelWidth: number;
  macroBuilderOpen: boolean;
  macroBuilderSource: string | null;
  mobileDrawerOpen: boolean;
  mobileSheetOpen: boolean;
  annotationMultiSelect?: boolean;
  existingTextSelection: ExistingPdfTextSelection | null;
  cadGridMode: CadGridMode;
  cadIsoplane: IsoplaneMode;
  cadGridSnap: boolean;
  cadGridSpacing: number;
  cadToolsOpen: boolean;
}
