import type { PdfAnnotation } from './types';

function textBoxBorderWidth(annotation: PdfAnnotation): number {
  const { borderWidth, borderColor, strokeWidth, strokeColor } = annotation.data;
  if (typeof borderWidth === 'number') return borderWidth;
  if (typeof strokeWidth === 'number') return strokeWidth;
  const color = borderColor ?? strokeColor;
  return typeof color === 'string' && color.toLowerCase() !== '#ffffff' ? 1.5 : 0;
}

export function readFillColor(annotation: PdfAnnotation, fallback = 'transparent'): string {
  const data = annotation.data;
  if (typeof data.backgroundColor === 'string') return data.backgroundColor;
  if (typeof data.fillColor === 'string') return data.fillColor;
  switch (annotation.type) {
    case 'highlight': return '#FFFF00';
    case 'comment': return '#fff7cc';
    case 'sticky-note': return '#fde047';
    case 'stamp': return '#fef2f2';
    case 'callout': return '#ffffff';
    case 'textbox': return textBoxBorderWidth(annotation) > 0 ? '#ffffff' : 'transparent';
    case 'shape-rect': case 'shape-ellipse': case 'shape-polygon': case 'shape-cloud': return 'transparent';
    case 'area-takeoff': return 'rgba(59, 130, 246, 0.15)';
    default: return fallback;
  }
}

export function readStrokeColor(annotation: PdfAnnotation, fallback = '#60a5fa'): string {
  const data = annotation.data;
  const color = typeof data.borderColor === 'string' ? data.borderColor
    : typeof data.strokeColor === 'string' ? data.strokeColor : undefined;
  if (annotation.type === 'textbox' || annotation.type === 'callout') {
    return color && color.toLowerCase() !== '#ffffff' ? color
      : data.textColor ?? (annotation.type === 'textbox' ? '#60a5fa' : '#475569');
  }
  if (color !== undefined) return color;
  switch (annotation.type) {
    case 'shape-rect': case 'shape-ellipse': case 'shape-polygon': case 'shape-cloud': return '#3b82f6';
    case 'line': case 'arrow': return '#111827';
    case 'ink': case 'underline': case 'strikeout': return '#000000';
    case 'area-takeoff': case 'perimeter-takeoff': return '#2563eb';
    case 'stamp': return '#ef4444';
    default: return fallback;
  }
}

export function readStrokeWidth(annotation: PdfAnnotation, fallback = 1): number {
  if (annotation.type === 'textbox') return textBoxBorderWidth(annotation);
  if (typeof annotation.data.borderWidth === 'number') return annotation.data.borderWidth;
  if (typeof annotation.data.strokeWidth === 'number') return annotation.data.strokeWidth;
  switch (annotation.type) {
    case 'shape-rect': case 'shape-ellipse': case 'shape-polygon': case 'shape-cloud':
    case 'line': case 'arrow': case 'ink': case 'area-takeoff': case 'perimeter-takeoff': return 2;
    case 'callout': return 1.5;
    case 'stamp': return 3;
    default: return fallback;
  }
}

export function readAppearanceOpacity(annotation: PdfAnnotation): number {
  return annotation.data.opacity ?? (annotation.type === 'highlight' ? 0.35 : 1);
}
