import type { AnnotationData, AnnotationStyle, PdfAnnotation } from './types';
import { normalizeCalloutTextRuns, isCalloutRunSize } from './calloutTextRuns';
import { freeTextFace } from './freeTextTypography';
import { primaryCalloutLeader } from './callout-geometry';
import { getEditableAppearanceFields, getTransferableAppearanceFields, type AppearanceField } from './appearanceCapabilities';
import { readAppearanceOpacity, readFillColor, readStrokeColor, readStrokeWidth } from './readers';
import { guardNativeInteropAnnotationPatch, guardNativeInteropStylePatch, isImportedBoxArtworkReadOnly, isImportedStampArtworkReadOnly } from './nativeInteropFidelity';

export type AppearancePatch = Partial<AnnotationStyle> & Partial<AnnotationData>;
export interface AppearanceUpdate { id: string; patch: AppearancePatch }

function same(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));
}

const aliases = { fill: 'backgroundColor', stroke: 'borderColor', strokeWidth: 'borderWidth' } as const;
const storedAliases = { backgroundColor: 'fillColor', borderColor: 'strokeColor', borderWidth: 'strokeWidth' } as const;
const note = (a: Pick<PdfAnnotation, 'type'>) => a.type === 'comment' || a.type === 'sticky-note';

// Keep style extraction limited to attributes that are actually representable.
// Arbitrary original artwork and protected rich-text runs are not a uniform style.
export function resolveAppearance(annotation: PdfAnnotation): AnnotationData {
  if (isImportedBoxArtworkReadOnly(annotation) || isImportedStampArtworkReadOnly(annotation)
    || (annotation.type === 'stamp' && (annotation.data.restraintType || annotation.data.componentType))) return {};
  const result: AnnotationData = {};
  const d = annotation.data;
  for (const field of getTransferableAppearanceFields(annotation.type)) {
    let value: unknown = d[field];
    switch (field) {
      case 'backgroundColor':
        value = note(annotation) ? d.borderColor ?? d.backgroundColor ?? '#fde047' : readFillColor(annotation);
        break;
      case 'borderColor':
        // Squiggly native fallback depends on markup provenance; do not invent it.
        if (annotation.type === 'squiggly' && d.borderColor === undefined && d.strokeColor === undefined) break;
        value = readStrokeColor(annotation); break;
      case 'borderWidth':
        if (annotation.type === 'squiggly' && d.borderWidth === undefined && d.strokeWidth === undefined) break;
        value = readStrokeWidth(annotation); break;
      case 'opacity':
        if (annotation.type !== 'squiggly') value = readAppearanceOpacity(annotation);
        break;
      case 'borderStyle': value = d.borderStyle ?? 'solid'; break;
      case 'lineStartCap': value = d.lineStartCap ?? 'none'; break;
      case 'lineEndCap': value = d.lineEndCap ?? (annotation.type === 'arrow' ? 'arrow' : 'none'); break;
      case 'arrowHead': {
        const primary = primaryCalloutLeader(d);
        const head = primary?.arrowHead ?? d.arrowHead ?? 'open';
        // Do not pretend that heterogeneous branch arrowheads form one style.
        value = d.leaders?.some(branch => (branch.arrowHead ?? 'open') !== head) ? undefined : head;
        break;
      }
      case 'fontFamily': value = d.fontFamily ?? 'Helvetica, Arial, sans-serif'; break;
      case 'fontSize': value = d.fontSize ?? (annotation.type === 'callout' ? 10 : annotation.type === 'stamp' ? 13 : 12); break;
      case 'fontWeight': value = d.fontWeight ?? 'normal'; break;
      case 'fontStyle': value = d.fontStyle ?? 'normal'; break;
      case 'textAlign': value = d.textAlign ?? 'left'; break;
      case 'textColor': value = d.textColor ?? (annotation.type === 'textbox' ? '#0f172a' : annotation.type === 'stamp' ? '#b91c1c' : '#111827'); break;
    }
    if (annotation.data.nativeInterop?.richText && ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'textAlign', 'textColor'].includes(field)) continue;
    if (value !== undefined) Object.assign(result, { [field]: value });
  }
  return result;
}

export type { AppearanceSnapshot } from '../appearance-tools/contracts';
import type { AppearanceSnapshot } from '../appearance-tools/contracts';

export function captureAppearance(source: PdfAnnotation): AppearanceSnapshot {
  return { type: source.type, properties: resolveAppearance(source) };
}

export function buildAppearancePatch(source: PdfAnnotation, target: PdfAnnotation, fields?: readonly AppearanceField[]): AppearancePatch {
  return buildSnapshotPatch(captureAppearance(source), target, fields);
}

export function buildSnapshotPatch(source: AppearanceSnapshot, target: PdfAnnotation, fields?: readonly AppearanceField[]): AppearancePatch {
  const appearance = source.properties;
  const result: AppearancePatch = {};
  for (const field of getTransferableAppearanceFields(target.type)) {
    if (fields && !fields.includes(field)) continue;
    // A note icon color is not a shape fill. Never transfer across those roles.
    if (field === 'backgroundColor' && note(source) !== note(target)) continue;
    if (field === 'backgroundColor' && target.type === 'highlight' && appearance[field] === 'transparent') continue;
    if (field === 'borderStyle' && (target.type === 'line' || target.type === 'arrow') && appearance[field] === 'none') continue;
    if (appearance[field] !== undefined) Object.assign(result, { [field]: appearance[field] });
  }
  return result;
}

/** Shared preparation for existing Inspector edits and explicit target-specific appearance operations. */
export function prepareAppearanceData(annotation: PdfAnnotation, requested: AppearancePatch, inspector = false): AnnotationData | undefined {
  if (annotation.data.locked === true && !(inspector && Object.hasOwn(requested, 'locked'))) return;
  // Explicit Match/Paste formatting of a native rich FreeText object uses
  // the destination's own XHTML, not source text or a flattened replacement.
  // Existing generic Inspector edit semantics remain unchanged.
  const richTypography = !inspector && annotation.data.nativeInterop?.richText === true
    && (annotation.type === 'textbox' || annotation.type === 'callout')
    && Boolean(annotation.data.nativeSourceRef) && !annotation.data.nativeCopySource;
  const typography = ['fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'textColor', 'textAlign'];
  const nativePaintTarget = !inspector && Boolean(annotation.data.nativeSourceRef && !annotation.data.nativeIdentityAmbiguous && !annotation.data.nativeCopySource)
    && (isImportedBoxArtworkReadOnly(annotation) || isImportedStampArtworkReadOnly(annotation));
  const guarded = nativePaintTarget
    ? Object.fromEntries(Object.entries(requested).filter(([field, value]) => {
        if (field === 'opacity') return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
        if (annotation.type === 'stamp') return false;
        if (field === 'borderColor' || field === 'backgroundColor') return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
          && typeof annotation.data[field] === 'string' && /^#[0-9a-f]{6}$/i.test(annotation.data[field] as string);
        if (field === 'borderWidth') return typeof value === 'number' && Number.isFinite(value) && value >= 0;
        return field === 'borderStyle' && ['solid','dashed','dotted'].includes(String(value));
      })) as AppearancePatch
    : richTypography
    ? Object.fromEntries(Object.entries(requested).filter(([field, value]) => typography.includes(field)
      && (field !== 'fontSize' || (typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 144))
      && (field !== 'fontFamily' || (typeof value === 'string' && /^[a-zA-Z0-9 ,_-]+$/.test(value)))
      && (field !== 'textColor' || (typeof value === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)))
      && (field !== 'fontWeight' || value === 'normal' || value === 'bold')
      && (field !== 'fontStyle' || value === 'normal' || value === 'italic')
      && (field !== 'textAlign' || value === 'left' || value === 'center' || value === 'right'))) as AppearancePatch
    : guardNativeInteropStylePatch(annotation, requested);
  const allowed = new Set<string>(inspector ? getEditableAppearanceFields(annotation.type) : getTransferableAppearanceFields(annotation.type));
  if (inspector) {
    allowed.add('locked');
    // Existing callout geometry editing is a separate, explicit Inspector action.
    if (annotation.type === 'callout') for (const field of ['shelfStyle', 'shelfLength', 'leaders']) allowed.add(field);
    if (note(annotation)) allowed.add('borderColor');
  }
  const next: AnnotationData = { ...annotation.data };
  const setField = (field: string, value: unknown) => {
    if (!allowed.has(field) || value === undefined) return;
    if (!inspector && field === 'arrowHead') {
      if (annotation.type !== 'callout' || annotation.data.nativeAppearanceImported || annotation.data.nativeInterop?.richText
        || !['open', 'filled', 'circle', 'square', 'slash', 'diamond', 'none'].includes(String(value))) return;
      const arrowHead = value as NonNullable<AnnotationData['arrowHead']>;
      if (next.leaders) next.leaders = next.leaders.map(branch => ({ ...branch, arrowHead }));
    }
    Object.assign(next, { [field]: value });
    const legacy = storedAliases[field as keyof typeof storedAliases];
    if (legacy && Object.hasOwn(annotation.data, legacy)) Object.assign(next, { [legacy]: value });
    if (field === 'backgroundColor' && note(annotation) && !Object.hasOwn(guarded, 'borderColor')) next.borderColor = value as string;
  };
  for (const field of allowed) if (Object.hasOwn(guarded, field)) setField(field, guarded[field]);
  for (const [alias, field] of Object.entries(aliases)) {
    if (!Object.hasOwn(guarded, field) && Object.hasOwn(guarded, alias)) setField(field, guarded[alias]);
  }
  if (!inspector && annotation.type === 'callout' && !annotation.data.nativeInterop?.richText && !annotation.data.nativeAppearanceImported) {
    const runs = normalizeCalloutTextRuns(annotation.data.calloutTextRuns, annotation.data.text ?? '');
    if (runs && (Object.hasOwn(guarded, 'fontFamily') || Object.hasOwn(guarded, 'fontSize'))) {
      const nextRuns = runs.map(run => ({
        ...run,
        ...(typeof guarded.fontFamily === 'string' ? { face: freeTextFace(guarded.fontFamily) } : {}),
        ...(isCalloutRunSize(guarded.fontSize) ? { fontSize: guarded.fontSize } : {}),
      }));
      next.calloutTextRuns = normalizeCalloutTextRuns(nextRuns, annotation.data.text ?? '');
    }
  }
  if (Object.keys(next).every(key => same(next[key], annotation.data[key]))) return;
  if (richTypography) {
    next.nativeInterop = { ...annotation.data.nativeInterop, fidelityClass: 'MUTATED_USER_EDIT', reason: 'USER_EDITED', richText: true };
  }
  const result = guardNativeInteropAnnotationPatch(annotation, { data: next }).data;
  if (!result || Object.keys(result).every(key => same(result[key], annotation.data[key]))) return;
  return result;
}
