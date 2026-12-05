import type {
  SymbolOccurrenceRef,
  SymbolPortDefinition,
  SymbolTemplateDefinition,
} from '../engineering-workspace/sourceRegions';
import { profileForRegion, type AcquiredRegion } from './contracts';
import { dist, extractPieces, pointAt, sub } from './geometry';

export interface ExtractSymbolTemplateInput {
  acquired: AcquiredRegion;
  name: string;
  componentType: string;
  portCount?: number;
  allowRotation?: boolean;
  allowReflection?: boolean;
  allowUniformScale?: boolean;
  customPortsSheet?: readonly SymbolPortDefinition[];
  customPortsLocal?: readonly SymbolPortDefinition[];
}

function unitVector(dx: number, dy: number): { x: number; y: number } {
  const n = Math.hypot(dx, dy);
  return n > 1e-8 ? { x: dx / n, y: dy / n } : { x: 1, y: 0 };
}

/** Extract a normalized, portable symbol template descriptor from acquired region geometry (C00.08a). */
export function extractSymbolTemplate(input: ExtractSymbolTemplateInput): SymbolTemplateDefinition {
  const region = input.acquired.input.region;
  const baseProfile = profileForRegion(region);
  const pieces = extractPieces(input.acquired, {
    ...baseProfile,
    representation: 'centerline',
    drafting: 'include',
    strokeFocus: 'all',
  });

  const rawSegments: { a: { x: number; y: number }; b: { x: number; y: number } }[] = [];
  const sourcePieceIds: string[] = [];
  const sourceOccurrenceRefs: SymbolOccurrenceRef[] = [];

  for (const piece of pieces) {
    sourcePieceIds.push(piece.id);
    if (piece.interval) {
      sourceOccurrenceRefs.push({
        pathId: piece.interval.pathId,
        ...(piece.interval.pageId ? { pageId: piece.interval.pageId } : {}),
        ...(piece.interval.pageNumber ? { pageNumber: piece.interval.pageNumber } : {}),
        regionId: region.id,
        interval: { t0: piece.interval.t0, t1: piece.interval.t1 },
      });
    } else {
      sourceOccurrenceRefs.push({
        pathId: piece.pathId,
        ...(region.pageId ? { pageId: region.pageId } : {}),
        pageNumber: region.pageNumber,
        regionId: region.id,
      });
    }

    if (piece.curve.kind === 'line') {
      rawSegments.push({ a: piece.curve.line.a, b: piece.curve.line.b });
    } else {
      const steps = 4;
      let prev = pointAt(piece.curve, 0);
      for (let i = 1; i <= steps; i++) {
        const next = pointAt(piece.curve, i / steps);
        if (dist(prev, next) > 1e-6) rawSegments.push({ a: prev, b: next });
        prev = next;
      }
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of rawSegments) {
    minX = Math.min(minX, s.a.x, s.b.x);
    minY = Math.min(minY, s.a.y, s.b.y);
    maxX = Math.max(maxX, s.a.x, s.b.x);
    maxY = Math.max(maxY, s.a.y, s.b.y);
  }
  if (!Number.isFinite(minX)) {
    minX = region.rect.x;
    minY = region.rect.y;
    maxX = region.rect.x + region.rect.width;
    maxY = region.rect.y + region.rect.height;
  }
  const scale = Math.max(1e-3, maxX - minX, maxY - minY);
  const origin = { x: minX, y: minY };
  const toLocal = (p: { x: number; y: number }) => ({
    x: Number(((p.x - origin.x) / scale).toFixed(6)),
    y: Number(((p.y - origin.y) / scale).toFixed(6)),
  });

  const normalizedSegments = rawSegments.map(s => ({ a: toLocal(s.a), b: toLocal(s.b) }));

  let ports: SymbolPortDefinition[];
  if (input.customPortsLocal?.length) {
    ports = input.customPortsLocal.map((p, idx) => ({
      ...p,
      id: p.id || `p-${idx + 1}`,
    }));
  } else if (input.customPortsSheet?.length) {
    ports = input.customPortsSheet.map((p, idx) => ({
      ...p,
      ...toLocal(p),
      id: p.id || `p-${idx + 1}`,
    }));
  } else {
    // Derive boundary degree-1 endpoints with outward direction vectors.
    const clusters: { point: { x: number; y: number }; dirs: { x: number; y: number }[] }[] = [];
    const tol = 0.04;
    const addEndpoint = (p: { x: number; y: number }, other: { x: number; y: number }) => {
      const d = sub(p, other);
      const u = unitVector(d.x, d.y);
      const hit = clusters.find(c => dist(c.point, p) <= tol);
      if (hit) hit.dirs.push(u);
      else clusters.push({ point: p, dirs: [u] });
    };
    for (const seg of normalizedSegments) {
      addEndpoint(seg.a, seg.b);
      addEndpoint(seg.b, seg.a);
    }
    const defaultConn: SymbolPortDefinition['connectionType'] =
      input.componentType === 'instrument' ? 'signal'
        : input.componentType === 'equipment' ? 'mechanical'
          : 'process';
    const degreeOne = clusters.filter(c => c.dirs.length === 1);
    const selected = (degreeOne.length ? degreeOne : clusters).slice(0, input.portCount ?? 8);
    ports = selected.map((c, idx) => ({
      id: `p-${idx + 1}`,
      x: c.point.x,
      y: c.point.y,
      orientation: c.dirs[0],
      connectionType: defaultConn,
    }));
  }

  const prev = region.recognition?.symbolTemplate;
  return {
    id: prev?.id ?? `sym-${crypto.randomUUID()}`,
    version: (prev?.version ?? 0) + 1,
    name: input.name.trim(),
    componentType: input.componentType.trim(),
    portCount: input.portCount ?? ports.length,
    allowRotation: input.allowRotation ?? prev?.allowRotation ?? true,
    allowReflection: input.allowReflection ?? prev?.allowReflection ?? false,
    allowUniformScale: input.allowUniformScale ?? prev?.allowUniformScale ?? true,
    normalizationTransform: { origin, scale },
    ports,
    segments: normalizedSegments,
    sourcePieceIds,
    sourceOccurrenceRefs,
    sourceRegionId: region.id,
  };
}
