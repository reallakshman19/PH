import type { AnnotationType } from '../annotations/annotationTypes';
import type { StyleField } from '../annotations/appearanceCapabilities';
import { FREE_TEXT_FONTS, freeTextFace, MAX_FREE_TEXT_FONT_SIZE, MIN_FREE_TEXT_FONT_SIZE } from '../annotations/freeTextTypography';

export const isNote = (tool: AnnotationType) => tool === 'comment' || tool === 'sticky-note';
const enumValues = {
  borderStyle: ['solid', 'dashed', 'dotted', 'none'],
  fontWeight: ['normal', 'bold'],
  fontStyle: ['normal', 'italic'],
  textAlign: ['left', 'center', 'right'],
  leaderStyle: ['straight', 'elbow'],
  arrowHead: ['open', 'filled', 'circle', 'square', 'slash', 'diamond', 'none'],
  lineStartCap: ['none', 'arrow', 'circle', 'square'],
  lineEndCap: ['none', 'arrow', 'circle', 'square'],
} satisfies Partial<Record<StyleField, string[]>>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function readStyleValue(tool: AnnotationType, field: StyleField, value: unknown, shared = false): string | number | boolean | undefined {
  if (field === 'autoSize') return typeof value === 'boolean' ? value : undefined;
  if (field === 'fontSize' || field === 'opacity' || field === 'borderWidth') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    const min = field === 'fontSize' ? (tool === 'stamp' ? 8 : MIN_FREE_TEXT_FONT_SIZE) : 0;
    const max = field === 'opacity' ? 1 : tool === 'stamp' ? 36 : MAX_FREE_TEXT_FONT_SIZE;
    return value >= min && value <= max ? value : undefined;
  }
  if (typeof value !== 'string') return;
  if (field === 'fontFamily') return shared ? (/^[a-zA-Z0-9 ,_'".-]{1,200}$/.test(value) ? value : undefined) : FREE_TEXT_FONTS[freeTextFace(value)].css;
  if (field === 'backgroundColor' || field === 'borderColor' || field === 'textColor') {
    if (field === 'backgroundColor' && value === 'transparent' && tool !== 'highlight' && !isNote(tool)) return value;
    if (shared && /^#[0-9a-f]{3}$/i.test(value)) return '#' + value.slice(1).toLowerCase().split('').map(c => c+c).join('');
    return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : undefined;
  }
  // The line renderers support the three drawn patterns; they have no hidden stroke mode.
  if (field === 'borderStyle' && value === 'none' && (tool === 'line' || tool === 'arrow')) return;
  return enumValues[field].includes(value) ? value : undefined;
}

