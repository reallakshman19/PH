import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PdfAnnotation } from '@/core/annotations/types';
import { CalloutNode } from './CalloutNode';
import { TextboxNode } from './TextboxNode';
import { CommentNode } from './CommentNode';
import { ShapeCloudNode } from './ShapeCloudNode';
import { StampNode } from './StampNode';

const callbacks = () => ({
  onSelect: vi.fn(),
  onTransformStart: vi.fn(),
  onDoubleClick: vi.fn(),
  onCommitEdit: vi.fn(),
});

describe('AnnotationNodes translucency and transparent background', () => {
  it('CalloutNode renders with translucent opacity and transparent background', () => {
    const handlers = callbacks();
    const annotation: PdfAnnotation & { type: 'callout' } = {
      id: 'callout-trans',
      type: 'callout',
      pageNumber: 1,
      rect: { x: 100, y: 100, width: 120, height: 40 },
      data: {
        text: 'Callout text',
        opacity: 0.5,
        backgroundColor: 'transparent',
        borderColor: '#2563eb',
      },
      createdAt: 1,
      updatedAt: 1,
    };

    const { container } = render(
      <CalloutNode
        annotation={annotation}
        rect={annotation.rect}
        scale={1}
        isSelected={false}
        {...handlers}
      />,
    );

    const root = container.querySelector('[data-annotation-container="callout"]') as HTMLDivElement;
    expect(root).toBeTruthy();
    expect(root.style.opacity).toBe('0.5');

    const box = container.querySelector('[data-annotation-type="callout"]') as HTMLDivElement;
    expect(box.style.background).toBe('transparent');
  });

  it('CalloutNode renders multiple branching leaders when annotation.data.leaders is set', () => {
    const handlers = callbacks();
    const annotation: PdfAnnotation & { type: 'callout' } = {
      id: 'callout-multi',
      type: 'callout',
      pageNumber: 1,
      rect: { x: 100, y: 100, width: 120, height: 40 },
      data: {
        text: 'Weld Notes',
        leaders: [
          { id: 'branch-1', anchor: { x: 40, y: 40 }, arrowHead: 'open' },
          { id: 'branch-2', anchor: { x: 260, y: 50 }, arrowHead: 'filled' },
        ],
      },
      createdAt: 1,
      updatedAt: 1,
    };

    const { container } = render(
      <CalloutNode
        annotation={annotation}
        rect={annotation.rect}
        scale={1}
        isSelected={true}
        {...handlers}
      />,
    );

    const polylines = container.querySelectorAll('polyline');
    // 2 branches * (1 wide hit target + 1 visible line) = 4 polylines
    expect(polylines.length).toBe(4);
  });

  it('CalloutNode editor hides scrollbars and commits pasted text on Enter', async () => {
    const handlers = callbacks();
    const annotation: PdfAnnotation & { type: 'callout' } = {
      id: 'callout-edit',
      type: 'callout',
      pageNumber: 1,
      rect: { x: 100, y: 100, width: 120, height: 40 },
      data: { text: 'Note' },
      createdAt: 1,
      updatedAt: 1,
    };

    render(
      <CalloutNode
        annotation={annotation}
        rect={annotation.rect}
        scale={1}
        isSelected
        isEditing
        editingValue="Initial"
        {...handlers}
      />,
    );

    const editor = screen.getByRole('textbox', { name: 'Callout text' });
    expect(editor.style.overflow).toBe('hidden');
    expect(editor.style.resize).toBe('none');
    expect(editor.style.scrollbarWidth).toBe('none');

    fireEvent.paste(editor, { clipboardData: { getData: () => ' committed' } });
    await waitFor(() => expect(editor).toHaveTextContent('Initial committed'));
    fireEvent.keyDown(editor, { key: 'Enter', shiftKey: false });
    expect(handlers.onCommitEdit).toHaveBeenCalledWith('Initial committed');
  });

  it('TextboxNode renders translucent, respects transparent background, and provides polished editor', () => {
    const handlers = callbacks();
    const annotation: PdfAnnotation & { type: 'textbox' } = {
      id: 'textbox-trans',
      type: 'textbox',
      pageNumber: 1,
      rect: { x: 50, y: 50, width: 100, height: 30 },
      data: {
        text: 'Text',
        opacity: 0.25,
        backgroundColor: 'transparent',
      },
      createdAt: 1,
      updatedAt: 1,
    };

    const { container, rerender } = render(
      <TextboxNode
        annotation={annotation}
        rect={annotation.rect}
        scale={1}
        isSelected={false}
        {...handlers}
      />,
    );

    const root = container.querySelector('[data-annotation-type="textbox"]') as HTMLDivElement;
    expect(root.style.opacity).toBe('0.25');
    expect(root.style.background).toBe('transparent');

    // Rerender in edit mode
    rerender(
      <TextboxNode
        annotation={annotation}
        rect={annotation.rect}
        scale={1}
        isSelected
        isEditing
        editingValue="Rest"
        {...handlers}
      />,
    );

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.style.overflow).toBe('hidden');
    expect(textarea.style.resize).toBe('none');
    expect(textarea.style.scrollbarWidth).toBe('none');

    fireEvent.change(textarea, { target: { value: 'Rest 2200' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(handlers.onCommitEdit).toHaveBeenCalledWith('Rest 2200');
  });

  it('CommentNode, ShapeCloudNode, and StampNode apply opacity and transparent background correctly', () => {
    const handlers = callbacks();
    const comment: PdfAnnotation & { type: 'comment' } = {
      id: 'comment-1',
      type: 'comment',
      pageNumber: 1,
      rect: { x: 10, y: 10, width: 50, height: 30 },
      data: { opacity: 0.6, backgroundColor: 'transparent' },
      createdAt: 1,
      updatedAt: 1,
    };
    const { container: commentContainer } = render(
      <CommentNode annotation={comment} rect={comment.rect} scale={1} isSelected={false} {...handlers} />,
    );
    const commentEl = commentContainer.querySelector('[data-annotation-type="comment"]') as HTMLDivElement;
    expect(commentEl.style.opacity).toBe('0.6');
    expect(commentEl.style.background).toBe('transparent');

    const cloud: PdfAnnotation & { type: 'shape-cloud' } = {
      id: 'cloud-1',
      type: 'shape-cloud',
      pageNumber: 1,
      rect: { x: 10, y: 10, width: 80, height: 60 },
      data: { opacity: 0.4 },
      createdAt: 1,
      updatedAt: 1,
    };
    const { container: cloudContainer } = render(
      <ShapeCloudNode annotation={cloud} rect={cloud.rect} scale={1} isSelected={false} {...handlers} />,
    );
    const cloudEl = cloudContainer.querySelector('[data-annotation-type="shape-cloud"]') as HTMLDivElement;
    expect(cloudEl.style.opacity).toBe('0.4');

    const stamp: PdfAnnotation & { type: 'stamp' } = {
      id: 'stamp-1',
      type: 'stamp',
      pageNumber: 1,
      rect: { x: 10, y: 10, width: 80, height: 40 },
      data: { opacity: 0.5, backgroundColor: 'transparent', text: 'APPROVED' },
      createdAt: 1,
      updatedAt: 1,
    };
    const { container: stampContainer } = render(
      <StampNode annotation={stamp} rect={stamp.rect} scale={1} isSelected={false} {...handlers} />,
    );
    const stampEl = stampContainer.querySelector('[data-annotation-type="stamp"]') as HTMLDivElement;
    expect(stampEl.style.opacity).toBe('0.5');
    expect(stampEl.style.background).toBe('transparent');
  });

  it('CalloutNode auto-expands multi-line editor without clamping to 1-line height', () => {
    const handlers = callbacks();
    const annotation: PdfAnnotation & { type: 'callout' } = {
      id: 'callout-multiline',
      type: 'callout',
      pageNumber: 1,
      rect: { x: 100, y: 100, width: 120, height: 26 },
      data: { text: 'Rest\nAxial Stop- Normal', backgroundColor: 'transparent' },
      createdAt: 1,
      updatedAt: 1,
    };

    render(
      <CalloutNode
        annotation={annotation}
        rect={annotation.rect}
        scale={1}
        isSelected
        isEditing
        editingValue={'Rest\nAxial Stop- Normal'}
        {...handlers}
      />,
    );

    const editor = screen.getByRole('textbox', { name: 'Callout text' });
    const parsedHeight = parseFloat(editor.style.height);
    expect(parsedHeight).toBeGreaterThanOrEqual(32);
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(handlers.onCommitEdit).toHaveBeenCalledWith('Rest\nAxial Stop- Normal');
  });

  it('CalloutNode renders draggable knee handle and triggers onKneeDragStart', () => {
    const handlers = callbacks();
    const onKneeDragStart = vi.fn();
    const onAnchorDragStart = vi.fn();
    const annotation: PdfAnnotation & { type: 'callout' } = {
      id: 'callout-knee-test',
      type: 'callout',
      pageNumber: 1,
      rect: { x: 50, y: 50, width: 100, height: 40 },
      data: {
        text: 'Ortho Callout',
        anchor: { x: 250, y: 150 },
        knee: { x: 250, y: 70 },
        leaderStyle: 'elbow',
      },
      createdAt: 1,
      updatedAt: 1,
    };

    render(
      <CalloutNode
        annotation={annotation}
        rect={annotation.rect}
        scale={1}
        isSelected
        anchorPoint={annotation.data.anchor}
        kneePoint={annotation.data.knee}
        onAnchorDragStart={onAnchorDragStart}
        onKneeDragStart={onKneeDragStart}
        {...handlers}
      />,
    );

    const kneeHandle = screen.getByTestId('callout-knee-handle');
    expect(kneeHandle).toBeInTheDocument();
    expect(kneeHandle.getAttribute('cx')).toBe('250');
    expect(kneeHandle.getAttribute('cy')).toBe('70');

    fireEvent.pointerDown(kneeHandle);
    expect(onKneeDragStart).toHaveBeenCalledTimes(1);

    const anchorHandle = screen.getByTestId('callout-anchor-handle');
    expect(anchorHandle).toBeInTheDocument();
  });
});
