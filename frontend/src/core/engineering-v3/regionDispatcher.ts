import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { pathSegments, segmentEnvelope } from '../engineering-canvas/curveIntersections';
import { sceneIntersects } from '../cad-geometry/sourceScene';
import { transformPoint } from '../cad-geometry/matrix';
import { pathGeometryBounds } from '../engineering-canvas/pathBounds';
import { transformNativePath } from '../engineering-canvas/pathTransforms';
import {
  detectAndResolveGroupCycles,
  resolveRegionPageNumber,
  type RecognitionGroup,
  type RecognitionGroupRelation,
  type SourceRegion,
  type SymbolTemplateDefinition,
} from '../engineering-workspace/sourceRegions';
import type { OcrPageResult } from '../ocr/types';
import { reviewGuidedOcrRegion, type GuidedRegionOcrResult } from '../ocr/guidedRegionOcr';
import type { DocumentMutationOwner } from '../session/mutationOwner';
import { acquireRegion } from './acquisition';
import { coordinateCallouts, slopeCallouts, type CoordinateCallout } from './callouts';
import type {
  AcquiredRegion,
  Box,
  RegionInput,
  RegionProfile,
  RegionResult,
  ScopedExclusionMask,
  SourceInterval,
} from './contracts';
import { contentFromOcrPage } from '../engineering-canvas/ocrCanvasBridge';
import type { AffineMatrix2D } from '../cad-geometry/types';
import {
  dimensionTexts,
  findDimensionCandidates,
  parseLengthMm,
  type DimensionText,
} from './dimensions';
import {
  createEditSession,
  dispatchEngineering,
  editedModel,
  type EditDocument,
  type EditSession,
} from './editing';
import { buildEngineeringModel, type EngineeringModel, type EngineeringOptions } from './engineering';
import { scheduleFromCadTable, scheduleFromGuidedTable, type MaterialSchedule } from './materialSchedule';
import { resolveRegionProfile, type ResolvedRegionProfile } from './regionProfile';
import { extractSymbolTemplate } from './symbolTemplates';
import { reconstructInWorker } from './workerClient';

export interface NativeEntityReference {
  pathId: string;
  regionId: string;
  pageId?: string;
  pageNumber: number;
  interval?: SourceInterval;
}

export interface EngineeringEntityReference {
  entityId: string;
  kind: 'route' | 'component' | 'schematic-link';
  regionId: string;
  sourceIntervals?: readonly SourceInterval[];
}

export interface ContentReference {
  kind: 'text' | 'table' | 'image' | 'dimension' | 'coordinate' | 'symbol-template' | 'note';
  regionId: string;
  pageId?: string;
  pageNumber: number;
  frameRect: Box;
  summary: string;
}

export type DownstreamUpdateTarget = 'canvas' | 'mto' | 'schematic' | '3d' | 'ocr';

export interface RegionContextObservation {
  regionId: string;
  relationship: RecognitionGroupRelation['relationship'];
  sourcePageId?: string;
  sourcePageNumber: number;
  frameRect: Box;
  transform?: RecognitionGroupRelation['transform'];
  materialSchedule?: MaterialSchedule;
  symbolTemplate?: SymbolTemplateDefinition;
  texts?: readonly DimensionText[];
  callouts?: readonly CoordinateCallout[];
  notes?: readonly string[];
  exclusionMask?: ScopedExclusionMask;
}

export interface RecognitionRequest {
  documentId: string;
  revisionId: string;
  region: SourceRegion;
  allRegions?: readonly SourceRegion[];
  relatedRegions?: readonly SourceRegion[];
  groups?: readonly RecognitionGroup[];
  profile?: ResolvedRegionProfile;
  ocrPage?: OcrPageResult;
  page?: PDFPageProxy;
  pageViewportTransform?: readonly number[];
  document?: PDFDocumentProxy;
  owner?: DocumentMutationOwner;
  existingSession?: EditSession;
  acquiredOverride?: AcquiredRegion;
  sourceVersion?: string;
  signal?: AbortSignal;
  generation?: number;
}

export interface RecognitionResult {
  regionId: string;
  pageId?: string;
  pageNumber: number;
  generation: number;
  stale?: boolean;
  cancelled?: boolean;
  profile: ResolvedRegionProfile;
  acquisitionKey: string;
  recognitionKey: string;
  regionResult?: RegionResult;
  model?: EngineeringModel;
  session?: EditSession;
  document?: EditDocument;
  ocrResult?: GuidedRegionOcrResult;
  materialSchedule?: MaterialSchedule;
  symbolTemplate?: SymbolTemplateDefinition;
  nativeEntities: NativeEntityReference[];
  engineeringEntities: EngineeringEntityReference[];
  extractedContent: ContentReference[];
  contextObservations: RegionContextObservation[];
  exclusionMasks: ScopedExclusionMask[];
  downstreamUpdates: DownstreamUpdateTarget[];
  notes: string[];
  errors: string[];
}

export interface BatchRecognitionResult {
  orderedRegionIds: string[];
  resultsByRegion: Map<string, RecognitionResult>;
  cycleWarnings: string[];
  errorsByRegion: Map<string, string[]>;
}

const MAX_ACQUISITION_CACHE = 48;
const MAX_RECOGNITION_CACHE = 96;

interface CachedAcquisition {
  key: string;
  acquired: AcquiredRegion;
}

interface CachedRecognition {
  key: string;
  result: RecognitionResult;
}

const acquisitionCache = new Map<string, CachedAcquisition>();
const pageVectorCache = new Map<string, CachedAcquisition>();
const recognitionCache = new Map<string, CachedRecognition>();
const latestGenerationByRegion = new Map<string, number>();

function touchLru<T>(map: Map<string, T>, key: string, value: T, limit: number) {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function clearRegionDispatcherCaches(documentId?: string): void {
  if (!documentId) {
    acquisitionCache.clear();
    pageVectorCache.clear();
    recognitionCache.clear();
    return;
  }
  const prefix = `${documentId}|`;
  for (const key of [...acquisitionCache.keys()]) {
    if (key.startsWith(prefix)) acquisitionCache.delete(key);
  }
  for (const key of [...pageVectorCache.keys()]) {
    if (key.startsWith(prefix)) pageVectorCache.delete(key);
  }
  for (const key of [...recognitionCache.keys()]) {
    if (key.startsWith(prefix)) recognitionCache.delete(key);
  }
}

export function invalidatePageAcquisitionCache(documentId: string, pageIdOrNumber: string | number): void {
  const token = String(pageIdOrNumber);
  for (const key of [...acquisitionCache.keys()]) {
    const parts = key.split('|');
    if (parts[0] === documentId && parts[1] === token) {
      acquisitionCache.delete(key);
    }
  }
  for (const key of [...pageVectorCache.keys()]) {
    const parts = key.split('|');
    if (parts[0] === documentId && parts[1] === token) {
      pageVectorCache.delete(key);
    }
  }
  for (const key of [...recognitionCache.keys()]) {
    const parts = key.split('|');
    if (parts[0] === documentId && parts[1] === token) {
      recognitionCache.delete(key);
    }
  }
}

export function beginRegionGeneration(regionId: string): number {
  const next = (latestGenerationByRegion.get(regionId) ?? 0) + 1;
  latestGenerationByRegion.set(regionId, next);
  return next;
}

export function isLatestRegionGeneration(regionId: string, generation: number): boolean {
  return (latestGenerationByRegion.get(regionId) ?? generation) <= generation;
}

function stableRectKey(rect: Box): string {
  return `${rect.x.toFixed(3)},${rect.y.toFixed(3)},${rect.width.toFixed(3)},${rect.height.toFixed(3)}`;
}

function pageTransformSignature(request: RecognitionRequest): string {
  const r = request.region;
  const cleanup = r.imageCleanup ? JSON.stringify(r.imageCleanup) : 'clean-none';
  const vt = request.pageViewportTransform
    ? request.pageViewportTransform.map(v => Number(v).toFixed(4)).join(',')
    : 'vt-page';
  return `${vt}|${r.ocrProfile ?? 'ocr-none'}|${cleanup}`;
}

// OCR results are published as immutable snapshots. A rerun may have equal
// counts and status while changing a token or its geometry.
const ocrSnapshotIds = new WeakMap<OcrPageResult, number>();
let ocrSnapshotSerial = 0;
function ocrSignature(ocrPage?: OcrPageResult): string {
  if (!ocrPage) return 'no-ocrPage';
  let snapshotId = ocrSnapshotIds.get(ocrPage);
  if (snapshotId === undefined) {
    snapshotId = ++ocrSnapshotSerial;
    ocrSnapshotIds.set(ocrPage, snapshotId);
  }
  return `ocr:${snapshotId}`;
}

export function buildAcquisitionCacheKey(request: RecognitionRequest, profile: ResolvedRegionProfile): string {
  const r = request.region;
  const pageToken = r.pageId ?? `p-${r.pageNumber}`;
  // This cache stores cropped acquisitions, even for native-only requests.
  // Only pageVectorCache may share data between different rectangles.
  const { x, y, width, height } = r.rect;
  const scope = JSON.stringify([x, y, width, height]);
  return [
    request.documentId,
    pageToken,
    request.revisionId,
    profile.source,
    scope,
    pageTransformSignature(request),
    ocrSignature(request.ocrPage),
    request.sourceVersion ?? 'v0',
  ].join('|');
}

function buildPageVectorCacheKey(request: RecognitionRequest): string {
  const r = request.region;
  const pageToken = r.pageId ?? `p-${r.pageNumber}`;
  return [
    request.documentId,
    pageToken,
    request.revisionId,
    'native-page',
    pageTransformSignature(request),
    request.sourceVersion ?? 'v0',
  ].join('|');
}

export function buildRecognitionCacheKey(
  acqKey: string,
  region: SourceRegion,
  profile: ResolvedRegionProfile,
  dependencyVersions: string,
): string {
  const digest = JSON.stringify({
    engine: profile.primaryEngine,
    purpose: profile.purpose,
    discipline: profile.discipline,
    source: profile.source,
    targets: profile.targets,
    eng: profile.engineeringProfile,
    dimensionUnit: region.recognition?.advanced?.dimensionUnit,
    ocr: profile.ocrProfile,
    sym: region.recognition?.symbolTemplate?.id ?? null,
    symV: region.recognition?.symbolTemplate?.version ?? null,
  });
  return [
    acqKey,
    region.id,
    stableRectKey(region.rect),
    digest,
    dependencyVersions,
  ].join('|');
}

function rectContainsPoint(rect: Box, x: number, y: number): boolean {
  return x >= rect.x - 1 && x <= rect.x + rect.width + 1 && y >= rect.y - 1 && y <= rect.y + rect.height + 1;
}

function rectIntersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function rectContainsRect(outer: Box, inner: Box): boolean {
  return (
    inner.x >= outer.x - 1
    && inner.y >= outer.y - 1
    && inner.x + inner.width <= outer.x + outer.width + 1
    && inner.y + inner.height <= outer.y + outer.height + 1
  );
}

function scopeAcquiredToRegion(fullPage: AcquiredRegion, input: RegionInput): AcquiredRegion {
  const rect = input.region.rect;
  if (
    fullPage.input.region.id === input.region.id
    && stableRectKey(fullPage.input.region.rect) === stableRectKey(rect)
  ) {
    return fullPage;
  }
  const paths = fullPage.paths.filter(p =>
    pathSegments(p).some(s => sceneIntersects(segmentEnvelope(s), rect)),
  );
  const text = fullPage.text.filter(t =>
    rectIntersects({ x: t.x, y: t.y, width: Math.max(1, t.width), height: Math.max(1, t.height) }, rect),
  );
  const ocr = fullPage.ocr.filter(c => {
    const cx = c.matrix[4];
    const cy = c.matrix[5];
    return rectContainsPoint(rect, cx, cy);
  });
  const raster = fullPage.raster.filter(trace =>
    trace.points.some(pt => rectContainsPoint(rect, pt.x, pt.y)),
  );
  return {
    input,
    paths,
    text,
    ocr,
    raster,
    ...(fullPage.imageXObjectCount !== undefined ? { imageXObjectCount: fullPage.imageXObjectCount } : {}),
    notes: [...fullPage.notes],
  };
}

function contextRelationshipFor(
  primary: SourceRegion,
  relRegion: SourceRegion,
  groups: readonly RecognitionGroup[],
): RecognitionGroupRelation['relationship'] {
  for (const g of groups) {
    if (!g.primaryRegionIds.includes(primary.id)) continue;
    const hit = g.relatedRegions.find(r => r.regionId === relRegion.id);
    if (hit) return hit.relationship;
  }
  const purpose = relRegion.recognition?.purpose;
  if (purpose === 'exclusion') return 'exclusion';
  if (purpose === 'material-table') return 'material-schedule';
  if (purpose === 'dimensions') return 'dimensions';
  if (purpose === 'coordinates') return 'coordinates';
  if (purpose === 'symbol-legend' || purpose === 'symbol-example') return 'legend';
  if (purpose === 'drawing-metadata') return 'metadata';
  return 'notes';
}

const CONTEXT_PRIORITY: Readonly<Record<string, number>> = {
  exclusion: 0,
  'material-table': 1,
  'symbol-example': 1,
  'symbol-legend': 1,
  dimensions: 2,
  coordinates: 2,
  'text-notes': 2,
  'drawing-metadata': 2,
  'general-cad': 3,
  unknown: 3,
  structural: 4,
  equipment: 4,
  schematic: 5,
  piping: 5,
  mixed: 6,
};

/** Topologically sort regions so exclusion/context/table/template regions run before primary piping/schematic regions. */
export function orderRegionsForExecution(
  selectedRegions: readonly SourceRegion[],
  allRegions: readonly SourceRegion[],
  groups: readonly RecognitionGroup[],
): { ordered: SourceRegion[]; warnings: string[]; edgesByPrimary: Map<string, RecognitionGroupRelation[]> } {
  const { edgesByPrimary, warnings } = detectAndResolveGroupCycles(allRegions, groups);
  const byId = new Map(selectedRegions.map(r => [r.id, r]));
  const selectedIds = new Set(byId.keys());
  const visited = new Map<string, 1 | 2>();
  const ordered: SourceRegion[] = [];

  const baseSorted = [...selectedRegions].sort((a, b) => {
    const pa = resolveRegionProfile(a).purpose;
    const pb = resolveRegionProfile(b).purpose;
    const diff = (CONTEXT_PRIORITY[pa] ?? 4) - (CONTEXT_PRIORITY[pb] ?? 4);
    if (diff !== 0) return diff;
    return a.pageNumber - b.pageNumber || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });

  const visit = (id: string) => {
    const st = visited.get(id);
    if (st === 1 || st === 2) return;
    visited.set(id, 1);
    for (const rel of edgesByPrimary.get(id) ?? []) {
      if (selectedIds.has(rel.regionId)) visit(rel.regionId);
    }
    visited.set(id, 2);
    const region = byId.get(id);
    if (region) ordered.push(region);
  };

  for (const r of baseSorted) visit(r.id);
  return { ordered, warnings, edgesByPrimary };
}

function defaultEngineProfile(region: SourceRegion, resolved: ResolvedRegionProfile): RegionProfile {
  if (resolved.engineeringProfile) return resolved.engineeringProfile;
  return {
    view: 'plan',
    representation: 'centerline',
    source: resolved.source,
    scale: region.scale,
    tolerancePt: 0.35,
    minPairWidthPt: 1,
    maxPairWidthPt: 50,
    thickStrokePt: 2,
    purpose: resolved.purpose,
    targets: resolved.targets,
  };
}

function sameSourcePage(a: SourceRegion, b: SourceRegion): boolean {
  if (a.pageId && b.pageId) return a.pageId === b.pageId;
  return a.pageNumber === b.pageNumber;
}

function collectNestedAndRelatedMasks(
  primary: SourceRegion,
  allRegions: readonly SourceRegion[],
  groups: readonly RecognitionGroup[],
  edges: readonly RecognitionGroupRelation[],
): { masks: ScopedExclusionMask[]; notes: string[] } {
  const masks: ScopedExclusionMask[] = [];
  const notes: string[] = [];
  const added = new Set<string>();

  const pushMask = (id: string, rect: Box, targets?: RecognitionGroupRelation['targets']) => {
    const key = `${id}|${stableRectKey(rect)}`;
    if (added.has(key)) return;
    added.add(key);
    masks.push({ id, rect, ...(targets?.length ? { targets } : {}) });
  };

  for (const rel of edges) {
    if (rel.relationship !== 'exclusion') continue;
    const targetRegion = allRegions.find(r => r.id === rel.regionId);
    if (!targetRegion) continue;
    if (!sameSourcePage(primary, targetRegion) && !rel.transform) {
      notes.push(`Skipped cross-page exclusion "${targetRegion.name}" without registered frame transform.`);
      continue;
    }
    const maskRect = rel.scopeRect
      ?? (rel.transform
        ? {
          x: targetRegion.rect.x + rel.transform.offsetX,
          y: targetRegion.rect.y + rel.transform.offsetY,
          width: targetRegion.rect.width * (rel.transform.scale ?? 1),
          height: targetRegion.rect.height * (rel.transform.scale ?? 1),
        }
        : targetRegion.rect);
    pushMask(targetRegion.id, maskRect, rel.targets);
  }

  for (const candidate of allRegions) {
    if (candidate.id === primary.id || !sameSourcePage(primary, candidate)) continue;
    const cp = resolveRegionProfile(candidate).purpose;
    const explicitlyExcluded = cp === 'exclusion' && (
      candidate.recognition?.parentRegionId === primary.id
      || rectIntersects(primary.rect, candidate.rect)
      || groups.some(g => g.primaryRegionIds.includes(primary.id) && g.relatedRegions.some(r => r.regionId === candidate.id && r.relationship === 'exclusion'))
    );
    const nestedAuxiliary = (cp === 'material-table' || cp === 'drawing-metadata')
      && (primary.recognition?.purpose === 'piping' || primary.recognition?.purpose === 'schematic' || primary.recognition?.purpose === 'mixed')
      && rectContainsRect(primary.rect, candidate.rect);
    if (explicitlyExcluded || nestedAuxiliary) {
      pushMask(candidate.id, candidate.rect);
    }
  }

  return { masks, notes };
}

async function resolveAcquired(
  request: RecognitionRequest,
  profile: ResolvedRegionProfile,
  acqKey: string,
): Promise<{ acquired: AcquiredRegion; cacheHit: boolean }> {
  if (request.acquiredOverride) {
    return { acquired: request.acquiredOverride, cacheHit: false };
  }
  const cached = acquisitionCache.get(acqKey);
  const input: RegionInput = {
    documentId: request.documentId,
    revision: request.revisionId,
    region: request.region,
  };
  if (cached) {
    return {
      acquired: scopeAcquiredToRegion(cached.acquired, input),
      cacheHit: true,
    };
  }
  if (!request.page) {
    return {
      acquired: {
        input,
        paths: [],
        text: [],
        ocr: [],
        raster: [],
        notes: ['No PDF page proxy provided; source acquisition deferred.'],
      },
      cacheHit: false,
    };
  }

  const engProfile = defaultEngineProfile(request.region, profile);
  if (profile.source !== 'raster') {
    const pageKey = buildPageVectorCacheKey(request);
    let fullAcquired = pageVectorCache.get(pageKey)?.acquired;
    if (!fullAcquired) {
      const view = request.page.getViewport({ scale: 1 });
      const wholePageInput: RegionInput = {
        documentId: request.documentId,
        revision: request.revisionId,
        region: {
          ...request.region,
          rect: { x: 0, y: 0, width: Math.max(1, view.width), height: Math.max(1, view.height) },
        },
      };
      fullAcquired = await acquireRegion(
        request.page,
        wholePageInput,
        { ...engProfile, source: 'native' },
        undefined,
        request.signal,
      );
      touchLru(pageVectorCache, pageKey, { key: pageKey, acquired: fullAcquired }, MAX_ACQUISITION_CACHE);
    }
    const scoped = scopeAcquiredToRegion(fullAcquired, input);
    const hasImages = (fullAcquired.imageXObjectCount ?? 0) > 0;
    if (profile.source === 'hybrid' || (profile.source === 'auto' && (hasImages || !scoped.paths.length))) {
      const hybridAcquired = await acquireRegion(
        request.page,
        input,
        engProfile,
        request.ocrPage,
        request.signal,
      );
      touchLru(acquisitionCache, acqKey, { key: acqKey, acquired: hybridAcquired }, MAX_ACQUISITION_CACHE);
      return { acquired: hybridAcquired, cacheHit: false };
    }
    let finalAcquired = scoped;
    if (request.ocrPage && request.ocrPage.pageNumber === input.region.pageNumber) {
      try {
        const vt = request.page.getViewport({ scale: 1 }).transform as AffineMatrix2D;
        const ocr = contentFromOcrPage(request.ocrPage, request.documentId, vt, input.region.rect);
        finalAcquired = { ...scoped, ocr };
      } catch (err) {
        finalAcquired = { ...scoped, notes: [...scoped.notes, 'OCR projection: ' + String(err)] };
      }
    }
    touchLru(acquisitionCache, acqKey, { key: acqKey, acquired: finalAcquired }, MAX_ACQUISITION_CACHE);
    return {
      acquired: finalAcquired,
      cacheHit: false,
    };
  }

  const rasterAcquired = await acquireRegion(request.page, input, engProfile, request.ocrPage, request.signal);
  touchLru(acquisitionCache, acqKey, { key: acqKey, acquired: rasterAcquired }, MAX_ACQUISITION_CACHE);
  return { acquired: rasterAcquired, cacheHit: false };
}

function emptyResult(
  request: RecognitionRequest,
  profile: ResolvedRegionProfile,
  generation: number,
  acqKey: string,
  recKey: string,
  partial?: Partial<RecognitionResult>,
): RecognitionResult {
  return {
    regionId: request.region.id,
    ...(request.region.pageId ? { pageId: request.region.pageId } : {}),
    pageNumber: request.region.pageNumber,
    generation,
    profile,
    acquisitionKey: acqKey,
    recognitionKey: recKey,
    nativeEntities: [],
    engineeringEntities: [],
    extractedContent: [],
    contextObservations: [],
    exclusionMasks: [],
    downstreamUpdates: ['canvas'],
    notes: [],
    errors: [],
    ...partial,
  };
}

/** Single-region intelligent Port/Reprocess dispatcher (C00.05 / C00.05a). */
export async function dispatchRegionRecognition(
  request: RecognitionRequest,
  priorResults?: ReadonlyMap<string, RecognitionResult>,
): Promise<RecognitionResult> {
  const generation = request.generation ?? beginRegionGeneration(request.region.id);
  const profile = request.profile ?? resolveRegionProfile(request.region);
  const allRegions = request.allRegions?.length
    ? request.allRegions
    : [request.region, ...(request.relatedRegions ?? [])];
  const groups = request.groups ?? [];
  const { edgesByPrimary, warnings: cycleWarnings } = detectAndResolveGroupCycles(allRegions, groups);
  const edges = edgesByPrimary.get(request.region.id) ?? [];

  const acqKey = buildAcquisitionCacheKey(request, profile);
  const depVersions = JSON.stringify(
    edges.map(e => ({
      id: e.regionId,
      rel: e.relationship,
      transform: e.transform,
      scopeRect: e.scopeRect,
      targets: e.targets,
      gen: priorResults?.get(e.regionId)?.generation ?? 0,
      key: priorResults?.get(e.regionId)?.recognitionKey ?? 'none',
    })),
  );
  const recKey = buildRecognitionCacheKey(acqKey, request.region, profile, depVersions);

  if (request.signal?.aborted) {
    return emptyResult(request, profile, generation, acqKey, recKey, {
      cancelled: true,
      notes: ['Recognition aborted before start.'],
    });
  }

  const cachedRec = recognitionCache.get(recKey);
  if (cachedRec && !request.existingSession && !request.acquiredOverride) {
    if (!isLatestRegionGeneration(request.region.id, generation)) {
      return { ...cachedRec.result, stale: true, generation };
    }
    return { ...cachedRec.result, generation };
  }

  const notes: string[] = [...cycleWarnings, ...(profile.advisories ?? [])];
  const errors: string[] = [];
  const extractedContent: ContentReference[] = [];
  const contextObservations: RegionContextObservation[] = [];

  let acquired: AcquiredRegion;
  try {
    const acq = await resolveAcquired(request, profile, acqKey);
    acquired = acq.acquired;
  } catch (err) {
    if (request.signal?.aborted) {
      return emptyResult(request, profile, generation, acqKey, recKey, {
        cancelled: true,
        notes: [...notes, 'Acquisition cancelled.'],
      });
    }
    return emptyResult(request, profile, generation, acqKey, recKey, {
      errors: [String(err)],
      notes,
    });
  }

  if (request.signal?.aborted) {
    return emptyResult(request, profile, generation, acqKey, recKey, {
      cancelled: true,
      notes: [...notes, 'Cancelled after source acquisition.'],
    });
  }
  if (!isLatestRegionGeneration(request.region.id, generation)) {
    return emptyResult(request, profile, generation, acqKey, recKey, {
      stale: true,
      notes: [...notes, 'Discarded stale result after newer edit or profile change.'],
    });
  }

  const nativeEntities: NativeEntityReference[] = acquired.paths.map(p => ({
    pathId: p.id,
    regionId: request.region.id,
    ...(request.region.pageId ? { pageId: request.region.pageId } : {}),
    pageNumber: request.region.pageNumber,
  }));

  const { masks: exclusionMasks, notes: maskNotes } = collectNestedAndRelatedMasks(
    request.region,
    allRegions,
    groups,
    edges,
  );
  notes.push(...maskNotes);

  // Collect related-region context strictly preserving source page/frame identity (C00.06a).
  const contextSchedules: MaterialSchedule[] = [];
  const contextTemplates: SymbolTemplateDefinition[] = [];
  const contextDimTexts: (DimensionText & {value:number})[] = [];
  const contextDimPaths: RegionResult['acquired']['paths'][number][] = [];

  const collectDimContext = (
    relRegion: SourceRegion,
    prior: RecognitionResult | undefined,
    transform?: RecognitionGroupRelation['transform'],
  ): DimensionText[] => {
    if (!prior?.regionResult||(prior.regionResult.profile.view==='section'||prior.regionResult.profile.view==='assembly-section')) return [];
    const scale = transform?.scale ?? 1;
    const offsetX = transform?.offsetX ?? 0;
    const offsetY = transform?.offsetY ?? 0;
    const matrix: AffineMatrix2D | undefined = transform
      ? [scale, 0, 0, scale, relRegion.rect.x * (1 - scale) + offsetX, relRegion.rect.y * (1 - scale) + offsetY]
      : undefined;
    if (matrix && (!(scale > 0) || !matrix.every(Number.isFinite))) return [];
    const namespace = [relRegion.pageId ?? relRegion.pageNumber, relRegion.id];
    const mapped = dimensionTexts(prior.regionResult).map(t => ({
      ...t,
      id: `ctx-dim/${JSON.stringify([...namespace, t.id])}`,
      center: matrix ? transformPoint(t.center, matrix) : t.center,
    }));
    const unit = relRegion.recognition?.advanced?.dimensionUnit ?? 'mm';
    for (const label of mapped) {
      const value = parseLengthMm(label.text, unit);
      if (value !== undefined && Number.isFinite(value)) contextDimTexts.push({ ...label, value });
    }
    for (const path of prior.regionResult.acquired.paths) {
      if (!matrix) {
        if (!contextDimPaths.some(existing => existing.id === path.id)) contextDimPaths.push(path);
        continue;
      }
      // Never register a clip in a different source-page coordinate frame.
      if (path.clips?.length) continue;
      const bounds = pathGeometryBounds(path);
      if (!bounds) continue;
      const id = `ctx-path/${JSON.stringify([...namespace, path.id])}`;
      if (!contextDimPaths.some(existing => existing.id === id)) {
        contextDimPaths.push(transformNativePath({ ...path, id, bounds }, matrix));
      }
    }
    return mapped;
  };

  for (const rel of edges) {
    if (rel.relationship === 'exclusion') continue;
    const relRegion = allRegions.find(r => r.id === rel.regionId);
    if (!relRegion) continue;
    const prior = priorResults?.get(rel.regionId);
    const sameFrame = sameSourcePage(request.region, relRegion) || Boolean(rel.transform);

    const obs: RegionContextObservation = {
      regionId: relRegion.id,
      relationship: rel.relationship,
      ...(relRegion.pageId ? { sourcePageId: relRegion.pageId } : {}),
      sourcePageNumber: relRegion.pageNumber,
      frameRect: relRegion.rect,
      ...(rel.transform ? { transform: rel.transform } : {}),
      notes: prior?.notes,
    };

    if (rel.relationship === 'material-schedule') {
      const sched = prior?.materialSchedule;
      if (sched) {
        obs.materialSchedule = sched;
        contextSchedules.push(sched);
      }
    } else if (rel.relationship === 'legend') {
      const tpl = prior?.symbolTemplate ?? relRegion.recognition?.symbolTemplate;
      if (tpl) {
        obs.symbolTemplate = tpl;
        contextTemplates.push(tpl);
      }
    } else if (rel.relationship === 'dimensions' || rel.relationship === 'coordinates') {
      if (!sameFrame) {
        notes.push(`Cross-page ${rel.relationship} region "${relRegion.name}" linked without frame transform; skipped direct XY matching.`);
      } else if (prior?.regionResult) {
        obs.texts = rel.relationship === 'dimensions'
          ? collectDimContext(relRegion, prior, rel.transform)
          : dimensionTexts(prior.regionResult);
        obs.callouts = coordinateCallouts(obs.texts);
      }
    }
    contextObservations.push(obs);
  }

  for (const relRegion of request.relatedRegions ?? []) {
    if (edges.some(e => e.regionId === relRegion.id)) continue;
    const relationship = contextRelationshipFor(request.region, relRegion, groups);
    const prior = priorResults?.get(relRegion.id);
    if (relationship === 'material-schedule' && prior?.materialSchedule) {
      contextSchedules.push(prior.materialSchedule);
    } else if (relationship === 'legend' && (prior?.symbolTemplate ?? relRegion.recognition?.symbolTemplate)) {
      contextTemplates.push((prior?.symbolTemplate ?? relRegion.recognition?.symbolTemplate)!);
    } else if (relationship === 'dimensions' && sameSourcePage(request.region, relRegion) && prior?.regionResult) {
      collectDimContext(relRegion, prior);
    }
  }

  // Handle OCR-backed regions (`material-table`, `text-notes`, `drawing-metadata`, or explicit OCR request).
  let ocrResult: GuidedRegionOcrResult | undefined;
  let materialSchedule: MaterialSchedule | undefined;
  const needsOcrEngine = profile.primaryEngine!=='section-v3' && profile.primaryEngine!=='assembly-section-v3' && (
    profile.primaryEngine === 'ocr-table'
    || profile.primaryEngine === 'ocr-text'
    || profile.primaryEngine === 'metadata-v3'
    || (profile.purpose === 'mixed' && (profile.targets.includes('tables') || profile.targets.includes('text') || profile.targets.includes('material-items')))
    || (profile.purpose === 'general-cad' && (profile.secondaryEngines.includes('ocr-table') || profile.secondaryEngines.includes('ocr-text'))));

  if (needsOcrEngine) {
    if (request.document && request.page && request.owner) {
      try {
        ocrResult = await reviewGuidedOcrRegion({
          document: request.document,
          page: request.page,
          region: request.region,
          owner: request.owner,
          signal: request.signal ?? new AbortController().signal,
        });
        if (ocrResult.kind === 'table' && ocrResult.table) {
          materialSchedule = scheduleFromGuidedTable(
            request.region.id,
            request.region.name,
            ocrResult.table,
            ocrResult.nativeByCell,
          );
          extractedContent.push({
            kind: 'table',
            regionId: request.region.id,
            ...(request.region.pageId ? { pageId: request.region.pageId } : {}),
            pageNumber: request.region.pageNumber,
            frameRect: request.region.rect,
            summary: `${ocrResult.table.rows.length} table rows`,
          });
        } else if (ocrResult.kind === 'text') {
          const textSummary = ocrResult.words.map(w => w.text).join(' ').trim();
          if (textSummary) {
            extractedContent.push({
              kind: 'text',
              regionId: request.region.id,
              ...(request.region.pageId ? { pageId: request.region.pageId } : {}),
              pageNumber: request.region.pageNumber,
              frameRect: request.region.rect,
              summary: textSummary.slice(0, 120),
            });
          }
        }
      } catch (err) {
        if (request.signal?.aborted) {
          return emptyResult(request, profile, generation, acqKey, recKey, {
            cancelled: true,
            notes: [...notes, 'OCR cancelled.'],
          });
        }
        errors.push(`OCR region review failed: ${String(err)}`);
      }
    } else {
      // Fallback safely to already-acquired OCR / native text tables.
      for (const item of acquired.ocr) {
        if (item.kind === 'table' && !materialSchedule) {
          materialSchedule = scheduleFromCadTable(item, request.region.id, request.region.name);
        }
        if (item.kind === 'text') {
          extractedContent.push({
            kind: 'text',
            regionId: request.region.id,
            ...(request.region.pageId ? { pageId: request.region.pageId } : {}),
            pageNumber: request.region.pageNumber,
            frameRect: request.region.rect,
            summary: item.text,
          });
        }
      }
      if (!acquired.ocr.length && acquired.text.length) {
        for (const t of acquired.text.slice(0, 32)) {
          extractedContent.push({
            kind: 'text',
            regionId: request.region.id,
            ...(request.region.pageId ? { pageId: request.region.pageId } : {}),
            pageNumber: request.region.pageNumber,
            frameRect: request.region.rect,
            summary: t.text,
          });
        }
      }
    }
  }

  // Handle Symbol Example / Legend descriptor extraction (C00.08a).
  let symbolTemplate: SymbolTemplateDefinition | undefined;
  if (profile.primaryEngine === 'symbol-template' || profile.primaryEngine === 'symbol-legend') {
    const existingTpl = request.region.recognition?.symbolTemplate;
    symbolTemplate = extractSymbolTemplate({
      acquired,
      name: existingTpl?.name ?? request.region.name,
      componentType: existingTpl?.componentType ?? 'valve',
      portCount: existingTpl?.portCount,
      allowRotation: existingTpl?.allowRotation,
      allowReflection: existingTpl?.allowReflection,
      allowUniformScale: existingTpl?.allowUniformScale,
      customPortsLocal: existingTpl?.ports,
    });
    extractedContent.push({
      kind: 'symbol-template',
      regionId: request.region.id,
      ...(request.region.pageId ? { pageId: request.region.pageId } : {}),
      pageNumber: request.region.pageNumber,
      frameRect: request.region.rect,
      summary: `${symbolTemplate.name} (${symbolTemplate.componentType}, ${symbolTemplate.ports?.length ?? 0} ports)`,
    });
  }

  // Build effective engineering profile with scoped exclusions & templates.
  const baseEngProfile = defaultEngineProfile(request.region, profile);
  const effectiveEngProfile: RegionProfile = {
    ...baseEngProfile,
    purpose: profile.purpose,
    targets: profile.targets,
    ...(profile.primaryEngine==='section-v3'?{
      sectionCutConfirmed:request.region.view==='section'&&request.region.recognition?.sectionCutConfirmed===true
        &&profile.purpose!=='schematic',
    }:{}),
    ...(exclusionMasks.length ? { excludedMasks: exclusionMasks, excludedRects: exclusionMasks.map(m => m.rect) } : {}),
    ...(contextTemplates.length || baseEngProfile.symbolTemplates?.length
      ? { symbolTemplates: [...(baseEngProfile.symbolTemplates ?? []), ...contextTemplates] }
      : {}),
  };

  // Determine whether reconstruction worker should run for this purpose/targets.
  const shouldRunPipingOrSchematic =
    profile.primaryEngine === 'section-v3'
    || profile.primaryEngine === 'assembly-section-v3'
    || profile.primaryEngine === 'piping-v3'
    || profile.primaryEngine === 'schematic-v3'
    || (profile.primaryEngine === 'mixed-v3'
      && (profile.targets.includes('pipe-routes') || profile.targets.includes('process-links') || profile.targets.includes('signal-links')));

  let regionResult: RegionResult;
  if (shouldRunPipingOrSchematic) {
    const reconstructionProfile: RegionProfile =
      profile.primaryEngine === 'schematic-v3' || (profile.purpose === 'mixed' && !profile.targets.includes('pipe-routes') && (profile.targets.includes('process-links') || profile.targets.includes('signal-links')))
        ? { ...effectiveEngProfile, view: 'schematic' }
        : effectiveEngProfile;
    regionResult = await reconstructInWorker(acquired, reconstructionProfile, request.signal);
  } else {
    // Preserve native vectors / OCR without invoking piping reconstruction (C00-T04 / C00-T05 / C00-T10 / C00-T24).
    const purposeNote =
      profile.purpose === 'exclusion'
        ? 'Exclusion region: omitted from engineering recognition; source appearance preserved.'
        : profile.purpose === 'structural' || profile.purpose === 'equipment'
          ? 'Unsupported structural/equipment recognition scope: native source geometry retained; no components inferred.'
          : profile.purpose === 'material-table'
            ? 'Material table region: OCR/table extraction only; no piping reconstructed.'
            : profile.purpose === 'dimensions' || profile.purpose === 'coordinates'
              ? 'Dimension/coordinate region: text & witness callouts extracted without piping reconstruction.'
              : 'General CAD mode: native source geometry preserved.';
    regionResult = {
      acquired,
      profile: effectiveEngProfile,
      routes: [],
      remainingPathIds: acquired.paths.map(p => p.id),
      notes: [...acquired.notes, purposeNote],
    };
  }

  if (request.signal?.aborted) {
    return emptyResult(request, profile, generation, acqKey, recKey, {
      cancelled: true,
      notes: [...notes, ...regionResult.notes, 'Cancelled during reconstruction.'],
    });
  }
  if (!isLatestRegionGeneration(request.region.id, generation)) {
    return emptyResult(request, profile, generation, acqKey, recKey, {
      stale: true,
      notes: [...notes, 'Discarded late reconstruction result after newer edit/profile.'],
    });
  }

  // Collect related dimensions as candidate evidence, not as manual
  // overrides. Replacing/removing a dependency must not pin an old length.
  const unit = request.region.recognition?.advanced?.dimensionUnit
    ?? request.existingSession?.present.options.dimensions?.unit ?? 'mm';
  let contextDimensions: ReturnType<typeof findDimensionCandidates> = [];
  if (shouldRunPipingOrSchematic && profile.purpose !== 'schematic'
    && regionResult.routes.length > 0 && contextDimTexts.length > 0) {
    const ids = new Set(regionResult.acquired.paths.map(p => p.id));
    const paths = [...regionResult.acquired.paths, ...contextDimPaths.filter(p => !ids.has(p.id))];
    const nativeLabels = dimensionTexts(regionResult);
    const labels = contextDimTexts.filter(t => !nativeLabels.some(native =>
      parseLengthMm(native.text, unit) === t.value && Math.hypot(
        native.center.x - t.center.x, native.center.y - t.center.y,
      ) < 2));
    contextDimensions = findDimensionCandidates(
      { ...regionResult, acquired: { ...regionResult.acquired, paths } },
      { ...request.existingSession?.present.options.dimensions, unit },
      labels,
    ).filter(candidate => candidate.labelId.startsWith('ctx-dim/')
      || candidate.dimensionPathId.startsWith('ctx-path/')
      || !ids.has(candidate.dimensionPathId.slice(0, candidate.dimensionPathId.lastIndexOf('/'))));
  }

  // Extract dimension/coordinate content for `dimensions` / `coordinates` / context consumption.
  if (profile.primaryEngine === 'dimensions-v3' || profile.primaryEngine === 'coordinates-v3' || profile.targets.includes('dimensions') || profile.targets.includes('coordinates')) {
    const dimTexts = dimensionTexts(regionResult);
    const dimUnit = request.region.recognition?.advanced?.dimensionUnit ?? 'mm';
    for (const d of dimTexts) {
      const mm = parseLengthMm(d.text, dimUnit);
      if (mm !== undefined) {
        extractedContent.push({
          kind: 'dimension',
          regionId: request.region.id,
          ...(request.region.pageId ? { pageId: request.region.pageId } : {}),
          pageNumber: request.region.pageNumber,
          frameRect: request.region.rect,
          summary: `${d.text} (${mm} mm)`,
        });
      }
    }
    const callouts = coordinateCallouts(dimTexts);
    for (const c of callouts) {
      extractedContent.push({
        kind: 'coordinate',
        regionId: request.region.id,
        ...(request.region.pageId ? { pageId: request.region.pageId } : {}),
        pageNumber: request.region.pageNumber,
        frameRect: request.region.rect,
        summary: c.text,
      });
    }
    for (const s of slopeCallouts(dimTexts)) {
      extractedContent.push({
        kind: 'dimension',
        regionId: request.region.id,
        ...(request.region.pageId ? { pageId: request.region.pageId } : {}),
        pageNumber: request.region.pageNumber,
        frameRect: request.region.rect,
        summary: s.text,
      });
    }
  }

  const engOptions: EngineeringOptions = {
    ...(contextSchedules.length ? { materialSchedules: contextSchedules } : {}),
    ...(contextTemplates.length ? { symbolTemplates: contextTemplates } : {}),
    contextDimensions,
    ...(request.region.recognition?.advanced?.dimensionUnit
      ? { dimensions: { ...request.existingSession?.present.options.dimensions, unit: request.region.recognition.advanced.dimensionUnit } }
      : {}),
  };

  let session: EditSession;
  let document: EditDocument;
  let model: EngineeringModel;
  if (request.existingSession) {
    session = dispatchEngineering(request.existingSession, {
      type: 'batch',
      commands: [
        { type: 'options', options: { ...request.existingSession.present.options, ...engOptions } },
        { type: 'replace-reconstruction', result: regionResult, resolvedProfile: profile },
      ],
    });
    document = session.present;
    model = editedModel(document);
  } else {
    session = createEditSession(regionResult, engOptions, profile);
    document = session.present;
    model = buildEngineeringModel(regionResult, engOptions);
  }

  const engineeringEntities: EngineeringEntityReference[] = [
    ...regionResult.routes.map(r => ({
      entityId: r.id,
      kind: 'route' as const,
      regionId: request.region.id,
      ...(r.sourceIntervals?.length ? { sourceIntervals: r.sourceIntervals } : {}),
    })),
    ...model.components.map(c => ({
      entityId: c.id,
      kind: 'component' as const,
      regionId: request.region.id,
    })),
  ];

  const downstreamUpdates = new Set<DownstreamUpdateTarget>(['canvas']);
  if (profile.purpose === 'material-table' || materialSchedule || contextSchedules.length || model.components.length) {
    downstreamUpdates.add('mto');
  }
  if (profile.purpose === 'schematic' || regionResult.profile.view === 'schematic') {
    downstreamUpdates.add('schematic');
  } else if (profile.purpose === 'piping' && model.spatial.routes.length) {
    downstreamUpdates.add('3d');
  }
  if (needsOcrEngine) downstreamUpdates.add('ocr');

  const finalResult: RecognitionResult = {
    regionId: request.region.id,
    ...(request.region.pageId ? { pageId: request.region.pageId } : {}),
    pageNumber: request.region.pageNumber,
    generation,
    profile,
    acquisitionKey: acqKey,
    recognitionKey: recKey,
    regionResult,
    model,
    session,
    document,
    ...(ocrResult ? { ocrResult } : {}),
    ...(materialSchedule ? { materialSchedule } : {}),
    ...(symbolTemplate ? { symbolTemplate } : {}),
    nativeEntities,
    engineeringEntities,
    extractedContent,
    contextObservations,
    exclusionMasks,
    downstreamUpdates: [...downstreamUpdates],
    notes: [...notes, ...regionResult.notes],
    errors,
  };

  if (!request.existingSession && !request.acquiredOverride && !errors.length) {
    touchLru(recognitionCache, recKey, { key: recKey, result: finalResult }, MAX_RECOGNITION_CACHE);
  }
  return finalResult;
}

/**
 * Process multiple selected regions in topological dependency order, sharing immutable
 * page acquisition caches and isolating partial failures so one error does not discard
 * other usable regions (C00.13 / C00-T13 / C00-T20).
 */
export async function dispatchRegionBatch(input: {
  documentId: string;
  revisionId: string;
  selectedRegions: readonly SourceRegion[];
  allRegions?: readonly SourceRegion[];
  groups?: readonly RecognitionGroup[];
  ocrPagesByNumber?: ReadonlyMap<number, OcrPageResult>;
  pagesByNumber?: ReadonlyMap<number, PDFPageProxy>;
  document?: PDFDocumentProxy;
  owner?: DocumentMutationOwner;
  sessionsByRegionId?: ReadonlyMap<string, EditSession>;
  signal?: AbortSignal;
}): Promise<BatchRecognitionResult> {
  const allRegions = input.allRegions?.length ? input.allRegions : input.selectedRegions;
  const groups = input.groups ?? [];
  const { ordered, warnings: cycleWarnings } = orderRegionsForExecution(input.selectedRegions, allRegions, groups);
  const resultsByRegion = new Map<string, RecognitionResult>();
  const errorsByRegion = new Map<string, string[]>();

  for (const region of ordered) {
    if (input.signal?.aborted) break;
    const pageNumber = resolveRegionPageNumber(region, input.owner?.session.pageGraph);
    const page = input.pagesByNumber?.get(pageNumber)
      ?? (input.document ? await input.document.getPage(pageNumber).catch(() => undefined) : undefined);
    try {
      const res = await dispatchRegionRecognition(
        {
          documentId: input.documentId,
          revisionId: input.revisionId,
          region: pageNumber !== region.pageNumber ? { ...region, pageNumber } : region,
          allRegions,
          groups,
          ocrPage: input.ocrPagesByNumber?.get(pageNumber),
          page,
          document: input.document,
          owner: input.owner,
          existingSession: input.sessionsByRegionId?.get(region.id),
          signal: input.signal,
        },
        resultsByRegion,
      );
      resultsByRegion.set(region.id, res);
      if (res.errors.length) errorsByRegion.set(region.id, res.errors);
    } catch (err) {
      errorsByRegion.set(region.id, [String(err)]);
    }
  }

  return {
    orderedRegionIds: ordered.map(r => r.id),
    resultsByRegion,
    cycleWarnings,
    errorsByRegion,
  };
}
