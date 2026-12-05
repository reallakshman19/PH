import React from 'react';
import {
  Type,
  Highlighter,
  Underline as UnderlineIcon,
  Strikethrough,
  Circle,
  Square,
  Stamp,
  MessageSquare,
  Undo,
  Redo,
  MoveRight,
  Minus,
  MessageCircle,
  Eye,
  EyeOff,
  PenTool as InkIcon,
  Cloud,
  Hexagon,
  SquareSquare,
  Activity,
  AlignLeft,
  AlignHorizontalDistributeCenter,
  AlignVerticalDistributeCenter,
  Copy,
  ClipboardPaste,
  CopyPlus,
  Trash2,
  Lock,
  ScanText,
  Waypoints,
} from 'lucide-react';
import { useEditorStore } from '@/core/editor/store';
import { useAnnotationStore } from '@/core/annotations/store';
import { useHistoryStore } from '@/core/document-history/store';
import { applyRedo, applyUndo } from '@/core/document-history/transactions';
import { useSessionStore } from '@/core/session/store';
import { useReviewStore } from '@/core/review/store';
import { useCalloutStore } from '@/core/callout/store';
import { useShallow } from 'zustand/react/shallow';
import type { ActiveTool } from '@/core/editor/types';
import type { AnnotationType } from '@/core/annotations/annotationTypes';
import { Button } from '@/components/ui/Button';
import {
  getToolDisabledReason,
  isToolDisabled,
} from '@/core/tool-policy/disabledTools';
import { Tooltip } from '@/components/ui/Tooltip';
import { WriterV2ToolbarControls } from '@/components/writer-v2/WriterV2ToolbarControls';
import { Separator } from '@/components/ui/Separator';

export const ToolbarComment: React.FC = () => {
  const { activeTool, setActiveTool } = useEditorStore(useShallow((state) => ({
    activeTool: state.activeTool,
    setActiveTool: state.setActiveTool,
  })));
  const calloutActiveTool = useCalloutStore((state) => state.activeTool);
  const setCalloutActiveTool = useCalloutStore((state) => state.setActiveTool);
  const {
    selectedAnnotationIds,
    copySelection,
    pasteClipboard,
    duplicateSelection,
    alignSelection,
    distributeSelection,
    deleteSelection,
    toggleLockSelection,
  } = useAnnotationStore(useShallow((state) => ({
    selectedAnnotationIds: state.selectedAnnotationIds,
    copySelection: state.copySelection,
    pasteClipboard: state.pasteClipboard,
    duplicateSelection: state.duplicateSelection,
    alignSelection: state.alignSelection,
    distributeSelection: state.distributeSelection,
    deleteSelection: state.deleteSelection,
    toggleLockSelection: state.toggleLockSelection,
  })));

  const { undoStack, redoStack } = useHistoryStore(useShallow((state) => ({
    undoStack: state.undoStack,
    redoStack: state.redoStack,
  })));

  const { viewState } = useSessionStore(useShallow((state) => ({
    viewState: state.viewState,
  })));
  const { hideResolved, setHideResolved } = useReviewStore(useShallow((state) => ({
    hideResolved: state.hideResolved,
    setHideResolved: state.setHideResolved,
  })));
  const hasSelection = selectedAnnotationIds.length > 0;

  const handleToolClick = (tool: AnnotationType) => {
    if (isToolDisabled(tool)) {
      setCalloutActiveTool('select');
      setActiveTool('select');
      return;
    }

    setCalloutActiveTool('select');
    setActiveTool(activeTool === tool ? 'select' : tool);
  };

  const disabledTitle = (tool: ActiveTool, fallback: string) => {
    return getToolDisabledReason(tool) ?? fallback;
  };

  const disabledClass = (tool: ActiveTool) => {
    return isToolDisabled(tool) ? 'opacity-50 cursor-not-allowed' : '';
  };

  const handleOcrToolClick = () => {
    if (calloutActiveTool === 'ocr-region') {
      setCalloutActiveTool('select');
      return;
    }
    setActiveTool('select');
    setCalloutActiveTool('ocr-region');
  };

  const getToolVariant = (tool: string) =>
    activeTool === tool ? 'secondary' : 'ghost';

  return (
    <div
      className="flex items-center space-x-1 shrink-0"
      role="toolbar"
      aria-label="Annotation tools"
    >
      <Tooltip content={disabledTitle('textbox', 'Text Box')}>
        <Button
          variant={getToolVariant('textbox')}
          size="icon"
          title={disabledTitle('textbox', 'Text Box')}
          aria-disabled={isToolDisabled('textbox')}
          className={disabledClass('textbox')}
          onClick={() => handleToolClick('textbox')}
        >
          <Type className="w-4 h-4" />
        </Button>
      </Tooltip>
      <WriterV2ToolbarControls />

      <Tooltip content="Highlight">
        <Button variant={getToolVariant('highlight')} size="icon" onClick={() => handleToolClick('highlight')}>
          <Highlighter className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content="Underline">
        <Button variant={getToolVariant('underline')} size="icon" onClick={() => handleToolClick('underline')}>
          <UnderlineIcon className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content="Strikeout">
        <Button variant={getToolVariant('strikeout')} size="icon" onClick={() => handleToolClick('strikeout')}>
          <Strikethrough className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('squiggly', 'Squiggly Underline')}>
        <Button
          variant={getToolVariant('squiggly')}
          size="icon"
          title={disabledTitle('squiggly', 'Squiggly Underline')}
          aria-disabled={isToolDisabled('squiggly')}
          className={disabledClass('squiggly')}
          onClick={() => handleToolClick('squiggly')}
        >
          <Activity className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('ink', 'Ink')}>
        <Button
          variant={getToolVariant('ink')}
          size="icon"
          title={disabledTitle('ink', 'Ink')}
          aria-disabled={isToolDisabled('ink')}
          className={disabledClass('ink')}
          onClick={() => handleToolClick('ink')}
        >
          <InkIcon className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('sticky-note', 'Sticky Note')}>
        <Button
          variant={getToolVariant('sticky-note')}
          size="icon"
          title={disabledTitle('sticky-note', 'Sticky Note')}
          aria-label="Sticky Note"
          aria-disabled={isToolDisabled('sticky-note')}
          className={disabledClass('sticky-note')}
          onClick={() => handleToolClick('sticky-note')}
        >
          <MessageSquare className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('comment', 'Comment Box')}>
        <Button
          variant={getToolVariant('comment')}
          size="icon"
          title={disabledTitle('comment', 'Comment Box')}
          aria-label="Comment Box"
          aria-disabled={isToolDisabled('comment')}
          className={disabledClass('comment')}
          onClick={() => handleToolClick('comment')}
        >
          <MessageCircle className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('callout', 'Callout')}>
        <Button
          variant={getToolVariant('callout')}
          size="icon"
          title={disabledTitle('callout', 'Callout')}
          aria-disabled={isToolDisabled('callout')}
          className={disabledClass('callout')}
          onClick={() => handleToolClick('callout')}
        >
          <SquareSquare className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('shape-rect', 'Rectangle Shape')}>
        <Button
          variant={getToolVariant('shape-rect')}
          size="icon"
          title={disabledTitle('shape-rect', 'Rectangle Shape')}
          aria-disabled={isToolDisabled('shape-rect')}
          className={disabledClass('shape-rect')}
          onClick={() => handleToolClick('shape-rect')}
        >
          <Square className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('shape-ellipse', 'Ellipse Shape')}>
        <Button
          variant={getToolVariant('shape-ellipse')}
          size="icon"
          title={disabledTitle('shape-ellipse', 'Ellipse Shape')}
          aria-disabled={isToolDisabled('shape-ellipse')}
          className={disabledClass('shape-ellipse')}
          onClick={() => handleToolClick('shape-ellipse')}
        >
          <Circle className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('shape-polygon', 'Polygon Shape')}>
        <Button
          variant={getToolVariant('shape-polygon')}
          size="icon"
          title={disabledTitle('shape-polygon', 'Polygon Shape')}
          aria-disabled={isToolDisabled('shape-polygon')}
          className={disabledClass('shape-polygon')}
          onClick={() => handleToolClick('shape-polygon')}
        >
          <Hexagon className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('shape-cloud', 'Cloud Shape')}>
        <Button
          variant={getToolVariant('shape-cloud')}
          size="icon"
          title={disabledTitle('shape-cloud', 'Cloud Shape')}
          aria-disabled={isToolDisabled('shape-cloud')}
          className={disabledClass('shape-cloud')}
          onClick={() => handleToolClick('shape-cloud')}
        >
          <Cloud className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('redaction', 'Redaction')}>
        <Button
          variant={getToolVariant('redaction')}
          size="icon"
          title={disabledTitle('redaction', 'Redaction')}
          aria-disabled={isToolDisabled('redaction')}
          className={disabledClass('redaction')}
          onClick={() => handleToolClick('redaction')}
        >
          <Square className="w-4 h-4 fill-black" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('stamp', 'Stamp')}>
        <Button
          variant={getToolVariant('stamp')}
          size="icon"
          title={disabledTitle('stamp', 'Stamp')}
          aria-disabled={isToolDisabled('stamp')}
          className={disabledClass('stamp')}
          onClick={() => handleToolClick('stamp')}
        >
          <Stamp className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('line', 'Line')}>
        <Button
          variant={getToolVariant('line')}
          size="icon"
          title={disabledTitle('line', 'Line')}
          aria-disabled={isToolDisabled('line')}
          className={disabledClass('line')}
          onClick={() => handleToolClick('line')}
        >
          <Minus className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content={disabledTitle('arrow', 'Arrow')}>
        <Button
          variant={getToolVariant('arrow')}
          size="icon"
          title={disabledTitle('arrow', 'Arrow')}
          aria-disabled={isToolDisabled('arrow')}
          className={disabledClass('arrow')}
          onClick={() => handleToolClick('arrow')}
        >
          <MoveRight className="w-4 h-4" />
        </Button>
      </Tooltip>
      <Tooltip content={disabledTitle('perimeter-takeoff', 'Polyline / Pipe Run (Double-click or Enter to finish)')}>
        <Button
          variant={getToolVariant('perimeter-takeoff')}
          size="icon"
          title={disabledTitle('perimeter-takeoff', 'Polyline / Pipe Run (Double-click or Enter to finish)')}
          aria-disabled={isToolDisabled('perimeter-takeoff')}
          className={disabledClass('perimeter-takeoff')}
          onClick={() => handleToolClick('perimeter-takeoff')}
        >
          <Waypoints className="w-4 h-4" />
        </Button>
      </Tooltip>
      <Tooltip content="OCR Region (Auto-text)">
        <Button
          variant={calloutActiveTool === 'ocr-region' ? 'secondary' : 'ghost'}
          size="icon"
          onClick={handleOcrToolClick}
        >
          <ScanText className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Separator orientation="vertical" className="h-6" />

      <Tooltip content="Copy">
        <Button variant="ghost" size="icon" aria-label="Copy annotation" onClick={copySelection} disabled={!hasSelection}>
          <Copy className="w-4 h-4" />
        </Button>
      </Tooltip>
      <Tooltip content="Paste">
        <Button variant="ghost" size="icon" aria-label="Paste annotation" onClick={() => pasteClipboard(viewState.currentPage)}>
          <ClipboardPaste className="w-4 h-4" />
        </Button>
      </Tooltip>
      <Tooltip content="Duplicate">
        <Button variant="ghost" size="icon" aria-label="Duplicate annotation" onClick={duplicateSelection} disabled={!hasSelection}>
          <CopyPlus className="w-4 h-4" />
        </Button>
      </Tooltip>
      <Tooltip content="Delete">
        <Button variant="ghost" size="icon" onClick={deleteSelection} disabled={!hasSelection} className="text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30">
          <Trash2 className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Separator orientation="vertical" className="h-6" />

      <Tooltip content="Align Left">
        <Button variant="ghost" size="icon" onClick={() => alignSelection('left')} disabled={selectedAnnotationIds.length < 2}>
          <AlignLeft className="w-4 h-4" />
        </Button>
      </Tooltip>
      <Tooltip content="Align Top">
        <Button variant="ghost" size="icon" onClick={() => alignSelection('top')} disabled={selectedAnnotationIds.length < 2}>
          <AlignLeft className="w-4 h-4 rotate-90" />
        </Button>
      </Tooltip>
      <Tooltip content="Distribute Horizontally">
        <Button variant="ghost" size="icon" onClick={() => distributeSelection('horizontal')} disabled={selectedAnnotationIds.length < 3}>
          <AlignHorizontalDistributeCenter className="w-4 h-4" />
        </Button>
      </Tooltip>
      <Tooltip content="Distribute Vertically">
        <Button variant="ghost" size="icon" onClick={() => distributeSelection('vertical')} disabled={selectedAnnotationIds.length < 3}>
          <AlignVerticalDistributeCenter className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Separator orientation="vertical" className="h-6" />

      <Tooltip content="Lock / Unlock">
        <Button variant="ghost" size="icon" onClick={toggleLockSelection} disabled={!hasSelection}>
          <Lock className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Separator orientation="vertical" className="h-6" />

      <Tooltip content="Undo">
        <Button variant="ghost" size="icon" aria-label="Undo" onClick={() => void applyUndo()} disabled={undoStack.length === 0}>
          <Undo className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Tooltip content="Redo">
        <Button variant="ghost" size="icon" aria-label="Redo" onClick={() => void applyRedo()} disabled={redoStack.length === 0}>
          <Redo className="w-4 h-4" />
        </Button>
      </Tooltip>

      <Separator orientation="vertical" className="h-6" />

      <Tooltip content={hideResolved ? "Show Resolved" : "Hide Resolved"}>
        <Button variant={hideResolved ? "secondary" : "ghost"} size="icon" onClick={() => setHideResolved(!hideResolved)}>
          {hideResolved ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
        </Button>
      </Tooltip>
    </div>
  );
};
