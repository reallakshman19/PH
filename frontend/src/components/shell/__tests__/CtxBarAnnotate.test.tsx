import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { CtxBar } from '../CtxBar';
import { useSessionStore } from '@/core/session/store';
import { useEditorStore } from '@/core/editor/store';
import { useCalloutStore } from '@/core/callout/store';
import { useReviewStore } from '@/core/review/store';
import { useAnnotationStore } from '@/core/annotations/store';

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => false,
}));

describe('CtxBar annotate mode', () => {
  beforeEach(() => {
    useEditorStore.setState({
      activeMode: 'annotate',
      activeTool: 'select',
    });
    useCalloutStore.setState({
      activeTool: 'select',
    });
    useReviewStore.setState({
      hideResolved: false,
      filterStatus: 'all',
    });
  });

  it('shows note, callout and stamp once on the main toolbar', () => {
    render(<CtxBar />);

    expect(screen.getByRole('button', { name: 'Highlight' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Comment' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sticky Note' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Callout' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stamp' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More' })).toBeTruthy();

    expect(screen.queryByRole('button', { name: 'Underline' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'More' }));

    expect(screen.getByRole('menu', { name: 'More annotation tools' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Underline/ })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /Sticky Note|Callout|Stamp/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /Visual Mask/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /OCR Area/ })).toBeTruthy();
    expect(screen.queryByText(/^Redact$/)).toBeNull();
  });

  it('renders More outside the scrolling toolbar and preserves outside-click and Escape dismissal', () => {
    const { container } = render(<CtxBar />);
    const more = screen.getByRole('button', { name: 'More' });
    fireEvent.click(more);
    const menu = screen.getByRole('menu', { name: 'More annotation tools' });
    expect(menu.parentElement).toBe(document.body);
    expect(container.contains(menu)).toBe(false);
    fireEvent.mouseDown(screen.getByRole('menuitem', { name: /Underline/ }));
    expect(screen.getByRole('menu', { name: 'More annotation tools' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'More annotation tools' })).toBeNull();
    expect(document.activeElement).toBe(more);
    fireEvent.click(more);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu', { name: 'More annotation tools' })).toBeNull();
  });

  it('activates a secondary annotation tool from More', () => {
    render(<CtxBar />);

    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Underline/ }));

    expect(useEditorStore.getState().activeTool).toBe('underline');
    expect(screen.queryByRole('menu', { name: 'More annotation tools' })).toBeNull();
  });

  it.each([
    ['Sticky Note', 'sticky-note'],
    ['Callout', 'callout'],
    ['Stamp', 'stamp'],
  ])('activates %s directly from the toolbar', (label, tool) => {
    render(<CtxBar />);
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(useEditorStore.getState().activeTool).toBe(tool);
  });

  it('routes OCR Area to the writer OCR-region tool', () => {
    useSessionStore.getState().openDocument({documentKey:'ocr-area-tool',fileName:'ocr-area.pdf',bytes:new Uint8Array([1]),pageCount:1});
    render(<CtxBar />);

    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /OCR Area/ }));

    expect(useEditorStore.getState().activeTool).toBe('select');
    expect(useCalloutStore.getState().activeTool).toBe('ocr-region');
  });

  it('renders quick fill buttons (Solid, Translucent, No BG) when an annotation is selected', () => {
    useAnnotationStore.setState({
      selectedAnnotationIds: ['annot-1'],
      annotations: [{
        id: 'annot-1',
        type: 'callout',
        pageNumber: 1,
        rect: { x: 10, y: 10, width: 100, height: 40 },
        createdAt: 1,
        updatedAt: 1,
        data: { text: 'Rest', backgroundColor: '#ffffff', opacity: 1 },
      }],
    });

    render(<CtxBar />);

    expect(screen.getByRole('button', { name: 'Solid' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Translucent' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'No BG' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Translucent' }));
    let annot = useAnnotationStore.getState().annotations.find((a) => a.id === 'annot-1');
    expect(annot?.data.opacity).toBe(0.5);

    fireEvent.click(screen.getByRole('button', { name: 'No BG' }));
    annot = useAnnotationStore.getState().annotations.find((a) => a.id === 'annot-1');
    expect(annot?.data.backgroundColor).toBe('transparent');
  });

  it('keeps Scale off Annotate and Draw, and opens calibration in Engg', () => {
    const { rerender } = render(<CtxBar />);
    expect(screen.queryByRole('button', { name: 'Scale' })).toBeNull();
    useEditorStore.setState({ activeMode: 'draw' });
    rerender(<CtxBar />);
    expect(screen.queryByRole('button', { name: 'Scale' })).toBeNull();
    useSessionStore.getState().openDocument({documentKey:'scale-tool',fileName:'scale.pdf',bytes:new Uint8Array([1]),pageCount:1});
    useEditorStore.setState({ activeMode: 'engg' });
    rerender(<CtxBar />);
    const scaleBtn = screen.getByRole('button', { name: 'Scale' });
    expect(scaleBtn).toBeTruthy();
    fireEvent.click(scaleBtn);
    expect(screen.getByText('Drawing Scale Calibration')).toBeTruthy();
  });
});
