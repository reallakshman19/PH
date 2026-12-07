import { describe, it, expect } from 'vitest';
import '@/core/annotations/register-all';
import { render } from '@testing-library/react';
import { ThumbnailPageOverlay } from '../ThumbnailPageOverlay';
import type { PdfAnnotation } from '@/core/annotations/types';
import type { WriterElementV2 } from '@/core/writer-v2/types';

describe('ThumbnailPageOverlay', () => {
  it('returns null if there are no annotations or writer elements on the page', () => {
    const { container } = render(
      <ThumbnailPageOverlay
        pageNumber={1}
        pageWidth={600}
        pageHeight={800}
        annotations={[]}
        writerElements={[]}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders SVG ink path for freehand ink drawings', () => {
    const mockInkAnnotation: PdfAnnotation = {
      id: 'ink-1',
      pageNumber: 2,
      type: 'ink',
      rect: { x: 50, y: 50, width: 100, height: 100 },
      data: {
        paths: [[50, 50, 75, 80, 100, 120, 150, 150]],
        borderColor: '#8b5cf6',
        borderWidth: 3,
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const { getByTestId, container } = render(
      <ThumbnailPageOverlay
        pageNumber={2}
        pageWidth={600}
        pageHeight={800}
        annotations={[mockInkAnnotation]}
        writerElements={[]}
      />,
    );

    const svg = getByTestId('thumbnail-overlay-page-2');
    expect(svg).toBeDefined();

    const path = container.querySelector('path');
    expect(path).not.toBeNull();
    expect(path?.getAttribute('d')).toBe('M 0.00 0.00 L 25.00 30.00 L 50.00 70.00 L 100.00 100.00');
    expect(path?.getAttribute('stroke')).toBe('#8b5cf6');
  });

  it('renders SVG line for arrow / line annotations', () => {
    const mockLineAnnotation: PdfAnnotation = {
      id: 'line-1',
      pageNumber: 3,
      type: 'arrow',
      rect: { x: 10, y: 10, width: 90, height: 90 },
      data: {
        coordinateSpace: 'rect-local',
        points: [90, 0, 0, 90],
        borderColor: '#ef4444',
        borderWidth: 2,
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const { container } = render(
      <ThumbnailPageOverlay
        pageNumber={3}
        pageWidth={600}
        pageHeight={800}
        annotations={[mockLineAnnotation]}
        writerElements={[]}
      />,
    );

    const line = container.querySelector('line');
    expect(line).not.toBeNull();
    expect(line?.getAttribute('x1')).toBe('90');
    expect(line?.getAttribute('y1')).toBe('0');
    expect(line?.getAttribute('x2')).toBe('0');
    expect(line?.getAttribute('y2')).toBe('90');
    expect(line?.getAttribute('stroke')).toBe('#ef4444');
    expect(line?.getAttribute('marker-end')).toBe(`url(#${container.querySelector('marker')?.id})`);
    expect(container.querySelector('[inert]')).not.toBeNull();
  });

  it('renders miniature preview for Writer V2 elements', () => {
    const mockWriterElement: WriterElementV2 = {
      id: 'w-1',
      documentFingerprint: 'doc-1',
      pageIndex: 1, // pageNumber 2
      type: 'richTextBox',
      rect: { x: 80, y: 120, width: 200, height: 60 },
      plainText: 'Header Title',
      style: { zIndex: 1 },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      locked: false,
      hidden: false,
    };

    const { container } = render(
      <ThumbnailPageOverlay
        pageNumber={2}
        pageWidth={600}
        pageHeight={800}
        annotations={[]}
        writerElements={[mockWriterElement]}
      />,
    );

    const rect = container.querySelector('rect');
    expect(rect).not.toBeNull();
    expect(rect?.getAttribute('x')).toBe('80');
    expect(rect?.getAttribute('y')).toBe('120');
    expect(rect?.getAttribute('width')).toBe('200');
    expect(rect?.getAttribute('height')).toBe('60');
  });

  it('renders transparent outline and real callout text and leaders without selection handles', () => {
    const base = { pageNumber: 1, createdAt: 0, updatedAt: 0 };
    const annotations: PdfAnnotation[] = [
      { ...base, id: 'polygon', type: 'shape-polygon', rect: { x: 40, y: 20, width: 80, height: 90 },
        data: { coordinateSpace: 'page', points: [40, 20, 120, 50, 80, 110], borderColor: '#e02020', backgroundColor: 'transparent' } },
      { ...base, id: 'callout', type: 'callout', rect: { x: 185, y: 160, width: 200, height: 40 },
        data: { text: 'PL5-GH steam', borderColor: '#a70000', leaders: [
          { id: 'primary', anchor: { x: 100, y: 70 }, leaderStyle: 'straight' },
          { id: 'other', anchor: { x: 100, y: 270 }, leaderStyle: 'straight' },
        ] } },
      { ...base, pageNumber: 2, id: 'other-page', type: 'textbox', rect: { x: 20, y: 20, width: 100, height: 50 }, data: { text: 'Do not leak' } },
    ];
    const { container, getByText, queryByText } = render(<ThumbnailPageOverlay pageNumber={1}
      pageWidth={600} pageHeight={800} annotations={annotations} writerElements={[]} />);
    const polygon = container.querySelector('[data-thumbnail-annotation="shape-polygon"] polygon');
    expect(polygon?.getAttribute('points')).toBe('0,0 80,30 40,90');
    expect(polygon?.getAttribute('fill')).toBe('transparent');
    expect(polygon?.getAttribute('stroke')).toBe('#e02020');
    expect(getByText('PL5-GH steam')).toBeDefined();
    expect(container.querySelectorAll('[data-thumbnail-annotation="callout"] polyline[stroke="#a70000"]')).toHaveLength(2);
    expect(container.querySelector('[data-testid="callout-anchor-handle"]')).toBeNull();
    expect(queryByText('Do not leak')).toBeNull();
  });
});
