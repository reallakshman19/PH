import { getAnnotationPageVertices } from '@/core/annotations/pointsSpace';
import type { EngineeringData } from '@/core/engineering-workspace/projectCodec';
import { DEFAULT_NTS_JOIN_MM, MAX_NTS_JOINS, endpointKey, validNtsLimit, withinNtsLimit, ntsGapMm, type JoinEndpoint, type NtsJoin } from './ntsJoin';

export interface NtsJoinProjectV1 {
  version: 1;
  sourcePdfSha256: string;
  basis: 'pdf-sheet-only';
  joins: readonly NtsJoin[];
}
const digest = /^sha256:[a-f0-9]{64}$/;
function invalid(): never { throw new Error('Invalid NTS join review data.'); }

export function parseNtsJoinProject(value: unknown, sourceSha: string | undefined): NtsJoinProjectV1 {
  if (!value || typeof value !== 'object') return invalid();
  const p = value as Partial<NtsJoinProjectV1>;
  if (p.version !== 1 || p.basis !== 'pdf-sheet-only' || typeof p.sourcePdfSha256 !== 'string' || !digest.test(p.sourcePdfSha256)
    || !Array.isArray(p.joins) || !p.joins.length || p.joins.length > MAX_NTS_JOINS) return invalid();
  if (p.sourcePdfSha256 !== sourceSha) throw new Error('NTS joins belong to a different PDF source.');
  const endpoints = new Set<string>();
  const parseEndpoint = (value: unknown, page: number): JoinEndpoint => {
    if (!value || typeof value !== 'object') return invalid();
    const e = value as Partial<JoinEndpoint>;
    if (typeof e.annotationId !== 'string' || !/^[\w:.~-]{1,160}$/.test(e.annotationId)
      || typeof e.vertex !== 'number' || !Number.isSafeInteger(e.vertex) || e.vertex < 0 || e.vertex > 250_000
      || typeof e.x !== 'number' || !Number.isFinite(e.x) || Math.abs(e.x) > 200_000
      || typeof e.y !== 'number' || !Number.isFinite(e.y) || Math.abs(e.y) > 200_000) return invalid();
    const endpoint = { annotationId: e.annotationId, vertex: e.vertex, x: e.x, y: e.y };
    const key = JSON.stringify([page, endpointKey(endpoint)]);
    if (endpoints.has(key)) return invalid();
    endpoints.add(key);
    return endpoint;
  };
  const joins = p.joins.map((value: unknown): NtsJoin => {
    if (!value || typeof value !== 'object') return invalid();
    const row = value as Partial<NtsJoin>;
    if (typeof row.pageNumber !== 'number' || !Number.isSafeInteger(row.pageNumber) || row.pageNumber < 1) return invalid();
    const a = parseEndpoint(row.a, row.pageNumber), b = parseEndpoint(row.b, row.pageNumber);
    const tolerance = row.sheetToleranceMm === undefined ? DEFAULT_NTS_JOIN_MM : row.sheetToleranceMm;
    if (!validNtsLimit(tolerance)) return invalid();
    if (a.annotationId === b.annotationId || endpointKey(a) >= endpointKey(b)
      || ntsGapMm(a, b) <= 1e-8 || !withinNtsLimit(a, b, tolerance)) return invalid();
    if (row.geometryBasis !== undefined && row.geometryBasis !== 'canvas-mto') return invalid();
    return { pageNumber: row.pageNumber, a, b, ...(row.geometryBasis ? {geometryBasis:row.geometryBasis} : {}),
      ...(row.sheetToleranceMm === undefined ? {} : {sheetToleranceMm:tolerance}) };
  });
  return { version: 1, sourcePdfSha256: p.sourcePdfSha256, basis: 'pdf-sheet-only', joins };
}

/** V1 legacy sheet receipts have no engineering references. New receipts must
 * resolve exactly against the Canvas geometry from the same project. */
export function assertCanvasJoinReferences(project: NtsJoinProjectV1, data?: EngineeringData): void {
  const byId=new Map(data?.objects.map(item=>[item.id,item]));
  for (const join of project.joins) {
    if (join.geometryBasis !== 'canvas-mto') continue;
    for (const endpoint of [join.a,join.b]) {
      const item=byId.get(endpoint.annotationId);
      if (!item || item.pageNumber!==join.pageNumber) throw new Error('NTS review references missing Canvas geometry.');
      const vertices=getAnnotationPageVertices(item);
      const point=vertices[endpoint.vertex];
      if ((endpoint.vertex!==0 && endpoint.vertex!==vertices.length-1)
        || !point || point.x!==endpoint.x || point.y!==endpoint.y) {
        throw new Error('NTS review endpoints do not match the saved Canvas geometry.');
      }
    }
  }
}
