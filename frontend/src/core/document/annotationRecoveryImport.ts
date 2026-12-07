import { isCloudArcStyle } from '@/core/annotations/cloudArcGeometry';
import { isAnnotationType } from '@/core/annotations/annotationTypes';
import type { AnnotationData, PdfAnnotation } from '@/core/annotations/types';

const supported = new Set(['textbox','callout','sticky-note','comment','shape-rect','shape-ellipse','line','arrow','ink','shape-polygon','shape-cloud','highlight','underline','strikeout','squiggly']);
const scalarFields = ['text','title','content','fontSize','fontWeight','fontStyle','fontFamily','textAlign','textColor',
  'lineHeight','autoSize','backgroundColor','borderColor','borderWidth','borderStyle','borderRadius','opacity','rotation',
  'leaderStyle','arrowHead','shelfStyle','shelfLength','lineStartCap','lineEndCap','coordinateSpace','cloudArcRadius',
  'cloudInverted','isCollapsed','author'] as const;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const point = (value: unknown) => record(value) && finite(value.x) && finite(value.y) ? { x: value.x, y: value.y } : undefined;
const numbers = (value: unknown): value is number[] => Array.isArray(value) && value.every(finite);

function portableData(source: Record<string, unknown>): AnnotationData {
  const data: Record<string, unknown> = {};
  for (const key of scalarFields) {
    const v = source[key];
    if (typeof v === 'string' || typeof v === 'boolean' || finite(v)) data[key] = v;
  }
  if (isCloudArcStyle(source.cloudArcStyle)) data.cloudArcStyle = source.cloudArcStyle;
  for (const key of ['anchor','knee','p1','p2']) {
    const p = point(source[key]);
    if (p) data[key] = p;
  }
  for (const key of ['points','textMarkupQuads']) if (numbers(source[key])) data[key] = [...source[key]];
  if (Array.isArray(source.paths) && source.paths.every(numbers)) data.paths = source.paths.map(path => [...path]);
  if (Array.isArray(source.leaders)) {
    const branches = source.leaders.flatMap((branch,index) => {
      if (!record(branch)) return [];
      const anchor = point(branch.anchor);
      if (!anchor) return [];
      const knee = point(branch.knee);
      return [{id:typeof branch.id==='string' ? branch.id : 'recovered-'+index,anchor,
        ...(knee?{knee}:{}),...(branch.leaderStyle==='straight'||branch.leaderStyle==='elbow'?{leaderStyle:branch.leaderStyle}:{}),
        ...(['open','filled','circle','square','slash','diamond','none'].includes(String(branch.arrowHead))?{arrowHead:branch.arrowHead}:{})}];
    });
    if (branches.length) data.leaders = branches;
  }
  // Do not import native identity, appearance references, review graph,
  // deletion claims, arbitrary assets, or unknown executable content.
  return data as AnnotationData;
}

function signature(item: PdfAnnotation): string {
  return JSON.stringify([item.type, item.pageNumber, item.rect.x, item.rect.y,
    item.rect.width, item.rect.height, portableData(item.data)]);
}

export interface RecoveryImportPlan {
  additions: PdfAnnotation[];
  unchanged: number;
  nativeCopies: number;
  unresolved: number;
  warnings: string[];
}

/** Import available editable content as independent objects. The input file
 * stays the portable record for unsupported fields and disputed native edits.
 * Never mint native edit/deletion authority from a recovery JSON. */
export function planAnnotationRecoveryImport(payload: unknown, input: {
  documentKey: string; pageCount: number; current: readonly PdfAnnotation[]; createId?: () => string;
}): RecoveryImportPlan {
  if (!record(payload) || payload.format !== 'docplane-annotation-recovery-v1'
    || !Array.isArray(payload.annotations)) throw new Error('Not a DocPlane annotation recovery file.');
  if (payload.documentKey !== input.documentKey) throw new Error('Open the matching original PDF before importing this recovery data.');
  const candidates: unknown[] = [...payload.annotations];
  let unresolved = Array.isArray(payload.nativeDeletionTombstones) ? payload.nativeDeletionTombstones.length : 0;
  const drafts: unknown[] = [payload.working,payload.disputed,
    ...(Array.isArray(payload.disputedDrafts)?payload.disputedDrafts:[])];
  const seenDrafts = new Set<string>();
  for (const draft of drafts) {
    if (record(draft) && draft.documentKey === input.documentKey && Array.isArray(draft.annotations)) {
      const key = JSON.stringify([draft.annotations,draft.nativeDeletionTombstones??[]]);
      if (seenDrafts.has(key)) continue;
      seenDrafts.add(key);
      candidates.push(...draft.annotations);
      if (Array.isArray(draft.nativeDeletionTombstones)) unresolved += draft.nativeDeletionTombstones.length;
    } else if (draft != null) unresolved++;
  }
  const additions: PdfAnnotation[] = [];
  const seen = new Set(input.current.map(signature));
  let unchanged = 0, nativeCopies = 0;
  for (const value of candidates) {
    if (!record(value) || !isAnnotationType(value.type) || !record(value.rect) || !record(value.data)
      || !finite(value.pageNumber) || !Number.isInteger(value.pageNumber)
      || value.pageNumber < 1 || value.pageNumber > input.pageCount
      || !finite(value.rect.x) || !finite(value.rect.y) || !finite(value.rect.width) || !finite(value.rect.height)
      || value.rect.width < 0 || value.rect.height < 0) { unresolved++; continue; }
    const source = value.data;
    const native = Boolean(source.nativeSourceRef || source.nativeOriginalName || source.nativeCopySource
      || source.nativeAppearanceImported || source.nativeAppearanceRef || source.nativeEditProvenance);
    // Unchanged native source rows are already in the PDF; never duplicate them.
    if (native && !source.nativeEditProvenance && !source.nativeCopySource) { unchanged++; continue; }
    if (!supported.has(value.type)) { unresolved++; continue; }
    const data = portableData(source);
    if (value.type === 'callout' && !data.anchor && !data.leaders?.length) { unresolved++; continue; }
    if (value.type === 'ink' && !data.paths?.length) { unresolved++; continue; }
    if ((value.type === 'shape-polygon' || (value.type === 'shape-cloud' && !data.cloudArcStyle))
      && !data.points?.length) { unresolved++; continue; }
    const item: PdfAnnotation = {
      id: '', type: value.type, pageNumber: value.pageNumber,
      rect: { x: value.rect.x, y: value.rect.y, width: value.rect.width, height: value.rect.height },
      data, createdAt: Date.now(), updatedAt: Date.now(),
    };
    const key = signature(item);
    if (seen.has(key)) { unchanged++; continue; }
    seen.add(key);
    item.id = (input.createId ?? (() => crypto.randomUUID()))();
    additions.push(item);
    if (native) nativeCopies++;
  }
  return { additions, unchanged, nativeCopies, unresolved,
    warnings: [
      ...(nativeCopies ? [nativeCopies + ' pending native edits recovered as independent editable copies; original objects unchanged.'] : []),
      ...(unresolved ? [unresolved + ' unsupported records or native deletion claims remain in the recovery file.'] : []),
      'Import restores portable geometry and text; original rich appearance, review threads and unsupported metadata remain in the recovery file.',
    ] };
}
