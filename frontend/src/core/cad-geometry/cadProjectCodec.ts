import type { SourceScenePath } from './sourceScene';
import type { AffineMatrix2D } from './types';
import { isPathTransform } from '../engineering-canvas/pathTransforms';

export const MAX_OFFSET_PT = 14400;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const PATH = /^cad-op-path-(\d+)-[1-9]\d*$/;

export interface CadPathEdit {
  pageNumber: number;
  pathId: string;
  pathSha256: string;
  x: number;
  y: number;
  hidden: boolean;
  /** Local page-space similarity transform, applied before x/y translation. */
  transform?: AffineMatrix2D;
}

export interface CadProjectV1 {
  version: 1;
  sourcePdfSha256: string;
  edits: CadPathEdit[];
}

export interface CadProjectV2 {
  version: 2;
  sourcePdfSha256: string;
  edits: CadPathEdit[];
}
export type CadProject = CadProjectV1 | CadProjectV2;

export function parseCadProject(value: unknown, sourceSha256: string | undefined): CadProject {
  function invalid(): never { throw new Error('Invalid or unsupported CAD project edit data.'); }
  if (!value || typeof value !== 'object') return invalid();
  const row = value as Partial<CadProject>;
  if ((row.version !== 1 && row.version !== 2) || typeof row.sourcePdfSha256 !== 'string' || !DIGEST.test(row.sourcePdfSha256)
    || !Array.isArray(row.edits) || row.edits.length === 0) return invalid();
  if (row.sourcePdfSha256 !== sourceSha256) {
    throw new Error('CAD project edits belong to a different source PDF.');
  }
  const seen = new Set<string>();
  const edits = row.edits.map((value: unknown): CadPathEdit => {
    if (!value || typeof value !== 'object') return invalid();
    const edit = value as Partial<CadPathEdit>;
    if (typeof edit.pathId !== 'string' || edit.pathId.length > 64 || typeof edit.pageNumber !== 'number'
      || !Number.isSafeInteger(edit.pageNumber) || edit.pageNumber < 1
      || Number(PATH.exec(edit.pathId)?.[1]) !== edit.pageNumber || seen.has(edit.pathId)
      || typeof edit.pathSha256 !== 'string' || !DIGEST.test(edit.pathSha256)
      || typeof edit.x !== 'number' || !Number.isFinite(edit.x) || Math.abs(edit.x) > MAX_OFFSET_PT
      || typeof edit.y !== 'number' || !Number.isFinite(edit.y) || Math.abs(edit.y) > MAX_OFFSET_PT
      || typeof edit.hidden !== 'boolean'
      || (edit.transform !== undefined && (row.version !== 2 || !isPathTransform(edit.transform)))
      || (!edit.hidden && edit.x === 0 && edit.y === 0 && !edit.transform)) return invalid();
    seen.add(edit.pathId);
    return { pageNumber: edit.pageNumber, pathId: edit.pathId, pathSha256: edit.pathSha256, x: edit.x, y: edit.y, hidden: edit.hidden,
      ...(edit.transform ? { transform: [...edit.transform] as AffineMatrix2D } : {}) };
  });
  return { version: row.version, sourcePdfSha256: row.sourcePdfSha256, edits };
}

/** Verifies both geometry and represented styling, not just a regenerated path ordinal. */
export async function cadPathSha256(path: SourceScenePath): Promise<string> {
  const canonical = JSON.stringify([
    path.paintingOp, path.strokeColor, path.fillColor, path.strokeWidth,
    path.dashArray, path.dashPhase, path.layerName, path.subpaths.map(sub => sub.operations),
  ]);
  const bytes = new TextEncoder().encode(canonical);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return 'sha256:' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
