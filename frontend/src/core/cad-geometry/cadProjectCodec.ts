import { parseCadPaintPatch, type CadPaintPatch } from '../engineering-canvas/pathAppearance';
import type { SourceScenePath } from './sourceScene';
import type { AffineMatrix2D } from './types';
import { isPathTransform, transformNativePath } from '../engineering-canvas/pathTransforms';
import { NATIVE_ID, parseNativePathData, materializeNativePath, type NativePathData } from '../engineering-canvas/nativePaths';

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
  /** Independent authored geometry, rather than a source-path delta. */
  native?: NativePathData;
  nativeOrder?: number;
  /** Local appearance-only override for a harvested source path. */
  appearance?: CadPaintPatch;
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
export interface CadProjectV3 {
  version: 3;
  sourcePdfSha256: string;
  edits: CadPathEdit[];
}
export type CadProject = CadProjectV1 | CadProjectV2 | CadProjectV3;

export function parseCadProject(value: unknown, sourceSha256: string | undefined): CadProject {
  function invalid(): never { throw new Error('Invalid or unsupported CAD project edit data.'); }
  if (!value || typeof value !== 'object') return invalid();
  const row = value as Partial<CadProject>;
  if ((row.version !== 1 && row.version !== 2 && row.version !== 3) || typeof row.sourcePdfSha256 !== 'string' || !DIGEST.test(row.sourcePdfSha256)
    || !Array.isArray(row.edits) || row.edits.length === 0) return invalid();
  if (row.sourcePdfSha256 !== sourceSha256) {
    throw new Error('CAD project edits belong to a different source PDF.');
  }
  return { version: row.version, sourcePdfSha256: row.sourcePdfSha256, edits: parseCadEdits(row.edits,row.version) };
}

/** Shared entity decoder; standalone drawings require authored geometry only. */
export function parseCadEdits(values:unknown,version:1|2|3,nativeOnly=false):CadPathEdit[]{
  function invalid():never{throw Error('Invalid or unsupported CAD project edit data.');}
  if(!Array.isArray(values))return invalid();
  const seen = new Set<string>();
  return values.map((value: unknown): CadPathEdit => {
    if (!value || typeof value !== 'object') return invalid();
    const edit = value as Partial<CadPathEdit>;
    const nativeId = typeof edit.pathId === 'string' ? NATIVE_ID.exec(edit.pathId) : null;
    if (typeof edit.pathId !== 'string' || edit.pathId.length > 64 || typeof edit.pageNumber !== 'number'
      || !Number.isSafeInteger(edit.pageNumber) || edit.pageNumber < 1
      || Number((nativeId ?? PATH.exec(edit.pathId))?.[1]) !== edit.pageNumber || seen.has(edit.pathId)
      || typeof edit.pathSha256 !== 'string' || !DIGEST.test(edit.pathSha256)
      || typeof edit.x !== 'number' || !Number.isFinite(edit.x) || Math.abs(edit.x) > MAX_OFFSET_PT
      || typeof edit.y !== 'number' || !Number.isFinite(edit.y) || Math.abs(edit.y) > MAX_OFFSET_PT
      || typeof edit.hidden !== 'boolean'
      || (edit.transform !== undefined && (version === 1 || !isPathTransform(edit.transform)))
      || (nativeId ? version !== 3 || edit.native === undefined || typeof edit.nativeOrder !== 'number' || !Number.isSafeInteger(edit.nativeOrder) || edit.nativeOrder < 0 : edit.native !== undefined || edit.nativeOrder !== undefined)
      || (nativeOnly && (!nativeId || edit.pageNumber!==1))
      || (edit.appearance !== undefined && (version !== 3 || Boolean(nativeId)))
      || (!nativeId && !edit.hidden && edit.x === 0 && edit.y === 0 && !edit.transform && edit.appearance === undefined)) return invalid();
    let native:NativePathData|undefined;
    if(nativeId){
      try{
        native=parseNativePathData(edit.native);
        const shape=materializeNativePath(edit.pathId,native);
        if(edit.transform)transformNativePath(shape,edit.transform);
      }catch{return invalid();}
    }
    let appearance: CadPaintPatch | undefined;
    if (edit.appearance !== undefined) { try { appearance = parseCadPaintPatch(edit.appearance); } catch { return invalid(); } if (!Object.keys(appearance).length) return invalid(); }
    seen.add(edit.pathId);
    return { pageNumber: edit.pageNumber, pathId: edit.pathId, pathSha256: edit.pathSha256, x: edit.x, y: edit.y, hidden: edit.hidden,
      ...(edit.transform ? { transform: [...edit.transform] as AffineMatrix2D } : {}),
      ...(native ? {native,nativeOrder:edit.nativeOrder} : {}), ...(appearance ? {appearance} : {}) };
  });
}

/** Verifies both geometry and represented styling, not just a regenerated path ordinal. */
export async function cadPathSha256(path: SourceScenePath): Promise<string> {
  const canonical = JSON.stringify([
    path.paintingOp, path.strokeColor, path.fillColor, path.strokeWidth,
    path.dashArray, path.dashPhase, path.layerName, path.subpaths.map(sub => sub.operations),
    ...(path.content?[path.content]:[]),
  ]);
  const bytes = new TextEncoder().encode(canonical);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return 'sha256:' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
