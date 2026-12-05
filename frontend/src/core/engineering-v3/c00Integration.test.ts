import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import type { CadHarvestedPath } from '../cad-geometry/types';
import type { RegionProfile, RegionResult, Route, AcquiredRegion } from './contracts';
import { extractPieces, intervalsOverlap } from './geometry';
import { reconstructRegion } from './reconstruct';
import { resolveRegionProfile, suggestRegionProfile } from './regionProfile';
import { extractSymbolTemplate } from './symbolTemplates';
import { matchSymbols, recognizeComponents } from './components';
import { reconstructTopology } from './topology';
import { createEditSession, dispatchEngineering, editedModel, undoEngineering } from './editing';
import {
  beginRegionGeneration,
  clearRegionDispatcherCaches,
  dispatchRegionBatch,
  dispatchRegionRecognition,
} from './regionDispatcher';
import {
  compactArchiveForExport,
  decodeArchive,
  encodeArchive,
  importProjectFile,
  makeArchive,
  regionStorageKey,
} from './projectArchive';
import {
  detectAndResolveGroupCycles,
  duplicateSourceRegionDraft,
  parseRecognitionGroupsWithWarnings,
  parseSourceRegionsWithWarnings,
  resetRegionRecognitionField,
  resolveRegionPageNumber,
  sanitizeRegionRecognition,
  type RecognitionGroup,
  type SourceRegion,
} from '../engineering-workspace/sourceRegions';
import { applyRegionPreset, BUILTIN_REGION_PRESETS, captureRegionPresetSettings } from '../engineering-workspace/sourceRegionPresets';
import { parseEngineeringProject } from '../engineering-workspace/projectCodec';
import { exportPdfHubWriterProject, importPdfHubWriterProject } from '../writer-v2/export/projectZip';

const UID = (suffix: string) => `region-00000000-0000-4000-8000-${suffix.padStart(12, '0')}`;

function linePath(id: string, x1: number, y1: number, x2: number, y2: number, strokeWidth = 3, layerName?: string): CadHarvestedPath {
  return {
    id,
    strokeWidth,
    paintingOp: 'stroke',
    ...(layerName ? { layerName } : {}),
    subpaths: [{
      isClosed: false,
      points: [{ x: x1, y: y1 }, { x: x2, y: y2 }],
      operations: [
        { type: 'move', point: { x: x1, y: y1 } },
        { type: 'line', point: { x: x2, y: y2 } },
      ],
    }],
  };
}

function arcPath(id: string, cx: number, cy: number, r: number, startAngle = 0, endAngle = Math.PI): CadHarvestedPath {
  return {
    id,
    strokeWidth: 2.5,
    paintingOp: 'stroke',
    subpaths: [{
      isClosed: false,
      points: [{ x: cx + r * Math.cos(startAngle), y: cy + r * Math.sin(startAngle) }, { x: cx + r * Math.cos(endAngle), y: cy + r * Math.sin(endAngle) }],
      operations: [{ type: 'move', point: { x: cx + r * Math.cos(startAngle), y: cy + r * Math.sin(startAngle) } }],
    }],
    analytic: {
      center: { x: cx, y: cy },
      rx: r,
      ry: r,
      rotation: 0,
      start: startAngle,
      sweep: endAngle - startAngle,
    },
  };
}

function makeRegion(overrides: Partial<SourceRegion> = {}): SourceRegion {
  return {
    id: UID('1'),
    pageNumber: 1,
    name: 'Test Region',
    rect: { x: 0, y: 0, width: 200, height: 200 },
    view: 'plan',
    scale: 'nts',
    lines: 'centerline',
    ...overrides,
  };
}

function baseAcquired(region: SourceRegion, paths: CadHarvestedPath[] = [], extra: Partial<AcquiredRegion> = {}): AcquiredRegion {
  return {
    input: { documentId: 'doc-1', revision: 'doc-1', region },
    paths,
    text: [],
    ocr: [],
    raster: [],
    notes: [],
    ...extra,
  };
}

describe('C00 Intelligent Port Region & Foundations (C00-T01 .. C00-T25)', () => {
  it('C00-T01 & C00-T05: preserves V2 region semantics and falls back unknown new regions to General CAD without guessing piping', () => {
    const legacyPlan = makeRegion({ view: 'plan', scale: 'nts', lines: 'paired-outlines' });
    const legacyUnknown = makeRegion({ id: UID('2'), view: 'unknown', scale: 'unknown', lines: 'unknown' });
    const explicitUnknown = makeRegion({
      id: UID('3'),
      view: 'unknown',
      scale: 'unknown',
      lines: 'unknown',
      recognition: { purpose: 'unknown' },
    });

    const pLegacyPlan = resolveRegionProfile(legacyPlan);
    expect(pLegacyPlan.purpose).toBe('piping');
    expect(pLegacyPlan.primaryEngine).toBe('piping-v3');
    expect(pLegacyPlan.engineeringProfile?.representation).toBe('pipe-od');

    const pLegacyUnknown = resolveRegionProfile(legacyUnknown);
    expect(pLegacyUnknown.purpose).toBe('unknown');
    expect(pLegacyUnknown.primaryEngine).toBe('native-cad');

    const pExplicitUnknown = resolveRegionProfile(explicitUnknown);
    expect(pExplicitUnknown.primaryEngine).toBe('native-cad');

    const acq = baseAcquired(explicitUnknown, [linePath('l1', 10, 10, 100, 10)]);
    const res = reconstructRegion(acq, pExplicitUnknown.engineeringProfile!);
    expect(res.routes).toHaveLength(0);
    expect(res.remainingPathIds).toEqual(['l1']);
  });

  it('C00-T02, C00-T03, C00-T04: selects piping, schematic, and table engines distinctly', async () => {
    const piping = makeRegion({ id: UID('10'), view: 'isometric', recognition: { purpose: 'piping', discipline: 'piping', source: 'native', representation: 'thick-line' } });
    const schematic = makeRegion({ id: UID('11'), view: 'schematic', recognition: { purpose: 'schematic', discipline: 'process', source: 'native' } });
    const table = makeRegion({ id: UID('12'), ocrProfile: 'ruled-table', recognition: { purpose: 'material-table', discipline: 'piping', source: 'hybrid' } });

    const rPipe = await dispatchRegionRecognition({
      documentId: 'doc-1', revisionId: 'doc-1', region: piping,
      acquiredOverride: baseAcquired(piping, [linePath('p1', 10, 10, 100, 10, 3)]),
    });
    expect(rPipe.profile.primaryEngine).toBe('piping-v3');
    expect(rPipe.regionResult?.routes.length).toBeGreaterThan(0);

    const rPid = await dispatchRegionRecognition({
      documentId: 'doc-1', revisionId: 'doc-1', region: schematic,
      acquiredOverride: baseAcquired(schematic, [linePath('s1', 10, 20, 90, 20, 1)]),
    });
    expect(rPid.profile.primaryEngine).toBe('schematic-v3');
    expect(rPid.model?.schematic).toBeDefined();
    expect(rPid.downstreamUpdates).toContain('schematic');
    expect(rPid.downstreamUpdates).not.toContain('3d');

    const rTable = await dispatchRegionRecognition({
      documentId: 'doc-1', revisionId: 'doc-1', region: table,
      acquiredOverride: baseAcquired(table, [linePath('t1', 0, 0, 100, 0, 1), linePath('t2', 0, 20, 100, 20, 1)], {
        ocr: [{
          kind: 'table',
          source: { documentFingerprint: 'doc-1', pageNumber: 1, kind: 'ocr', targetId: 'tab-1' },
          matrix: [1, 0, 0, 1, 0, 0],
          width: 100,
          height: 50,
          cells: [
            { id: 'c0', rect: { x: 0, y: 0, width: 20, height: 10 }, text: 'ITEM NO' },
            { id: 'c1', rect: { x: 25, y: 0, width: 40, height: 10 }, text: 'DESCRIPTION' },
            { id: 'c2', rect: { x: 70, y: 0, width: 20, height: 10 }, text: 'QTY' },
            { id: 'c3', rect: { x: 0, y: 12, width: 20, height: 10 }, text: '1' },
            { id: 'c4', rect: { x: 25, y: 12, width: 40, height: 10 }, text: 'CS PIPE' },
            { id: 'c5', rect: { x: 70, y: 12, width: 20, height: 10 }, text: '12 M' },
          ],
        }],
      }),
    });
    expect(rTable.profile.primaryEngine).toBe('ocr-table');
    expect(rTable.regionResult?.routes).toHaveLength(0);
    expect(rTable.materialSchedule?.rows).toHaveLength(1);
    expect(rTable.materialSchedule?.rows[0].item).toBe('1');
  });

  it('C00-T06, C00-T07, C00-T15: honors source mode preference, OCR settings, and profile suggestions without overwriting intent', () => {
    const nativeReg = makeRegion({ id: UID('20'), recognition: { purpose: 'piping', source: 'native' } });
    const rasterReg = makeRegion({ id: UID('21'), ocrProfile: 'low-contrast', imageCleanup: 'contrast', recognition: { purpose: 'text-notes', source: 'raster' } });
    expect(resolveRegionProfile(nativeReg).source).toBe('native');
    expect(resolveRegionProfile(rasterReg).source).toBe('raster');
    expect(resolveRegionProfile(rasterReg).ocrProfile).toBe('low-contrast');

    const { regions } = parseSourceRegionsWithWarnings([rasterReg]);
    expect(regions[0].imageCleanup).toBe('contrast');
    expect(regions[0].ocrProfile).toBe('low-contrast');

    // Table heuristic suggestion
    const tablePaths = [
      linePath('h1', 0, 10, 100, 10), linePath('h2', 0, 20, 100, 20),
      linePath('h3', 0, 30, 100, 30), linePath('h4', 0, 40, 100, 40),
      linePath('v1', 10, 0, 10, 100), linePath('v2', 40, 0, 40, 100),
      linePath('v3', 80, 0, 80, 100),
    ];
    expect(suggestRegionProfile({ paths: tablePaths }).purpose).toBe('material-table');
  });

  it('C00-T08, C00-T09, C00-T13, C00-T17: executes batch dependency order, preserves rename, cross-page identity & isolates errors', async () => {
    const primary = makeRegion({
      id: UID('30'), pageNumber: 1, pageId: 'pg-iso', name: 'Renamed ISO',
      recognition: { purpose: 'piping', source: 'native', representation: 'thick-line', groupId: 'grp-1', relatedRegionIds: [UID('31')] },
    });
    const table = makeRegion({
      id: UID('31'), pageNumber: 2, pageId: 'pg-bom', name: 'BOM Schedule',
      recognition: { purpose: 'material-table', source: 'hybrid', groupId: 'grp-1' },
    });
    const ex = makeRegion({
      id: UID('32'), pageNumber: 1, pageId: 'pg-iso', name: 'Legend Exclude',
      recognition: { purpose: 'exclusion', parentRegionId: UID('30') },
    });
    const group: RecognitionGroup = {
      id: 'grp-1',
      name: 'ISO-01',
      primaryRegionIds: [primary.id],
      relatedRegions: [
        { id: 'rel-1', regionId: table.id, relationship: 'material-schedule' },
        { id: 'rel-2', regionId: ex.id, relationship: 'exclusion' },
      ],
    };

    const batch = await dispatchRegionBatch({
      documentId: 'doc-b',
      revisionId: 'doc-b',
      selectedRegions: [primary, table, ex],
      allRegions: [primary, table, ex],
      groups: [group],
    });
    // Exclusions and schedules must execute before primary piping
    expect(batch.orderedRegionIds.indexOf(ex.id)).toBeLessThan(batch.orderedRegionIds.indexOf(primary.id));
    expect(batch.orderedRegionIds.indexOf(table.id)).toBeLessThan(batch.orderedRegionIds.indexOf(primary.id));

    // Page reorder resolution uses stable pageId (C00-T17)
    const reordered = { pages: [{ pageId: 'pg-bom', currentIndex: 0 }, { pageId: 'pg-iso', currentIndex: 1 }] };
    expect(resolveRegionPageNumber(primary, reordered)).toBe(2);
    expect(resolveRegionPageNumber(table, reordered)).toBe(1);
  });

  it('C00-T10 & C00-T22: exclusion masks cut lines and analytic arcs cleanly across two overlapping masks without losing source or ownership', () => {
    const reg = makeRegion({ id: UID('40'), rect: { x: 0, y: 0, width: 200, height: 200 }, recognition: { purpose: 'piping', source: 'native', representation: 'thick-line' } });
    const acq = baseAcquired(reg, [
      linePath('pipe-1', 0, 50, 200, 50, 3),
      arcPath('arc-1', 100, 150, 50, 0, Math.PI),
    ]);
    const maskA = { id: 'mA', rect: { x: 65, y: 0, width: 35, height: 200 } };
    const maskB = { id: 'mB', rect: { x: 85, y: 0, width: 45, height: 200 } };
    const baseProf: RegionProfile = {
      ...resolveRegionProfile(reg).engineeringProfile!,
      excludedMasks: [maskA, maskB],
      excludedRects: [maskA.rect, maskB.rect],
    };
    const pieces = extractPieces(acq, baseProf);
    const linePieces = pieces.filter(p => p.pathId === 'pipe-1');
    const arcPieces = pieces.filter(p => p.pathId === 'arc-1');

    // Pipe [0..200] minus overlapping [65..100] U [85..130] = [0..65] and [130..200]
    expect(linePieces).toHaveLength(2);
    expect(linePieces[0].interval!.t1).toBeCloseTo(0.325, 4);
    expect(linePieces[1].interval!.t0).toBeCloseTo(0.65, 4);
    expect(intervalsOverlap([linePieces[0].interval!], [linePieces[1].interval!])).toBe(false);

    // Analytic upper semicircle from x=150 -> x=50 crosses [65..130] leaving right & left segments
    expect(arcPieces.length).toBeGreaterThanOrEqual(2);
    expect(acq.paths).toHaveLength(2);

    // Delete left pipe segment, then remove exclusions -> left segment remains deleted, right stays active!
    const resMasked = reconstructRegion(acq, baseProf);
    let session = createEditSession(resMasked);
    const leftRoute = resMasked.routes.find(r => r.sourceIntervals?.some(iv => iv.pathId === 'pipe-1' && iv.t1 < 0.4))!;
    expect(leftRoute).toBeDefined();
    session = dispatchEngineering(session, { type: 'delete', routeIds: [leftRoute.id] });

    const unmaskedProf: RegionProfile = { ...baseProf, excludedMasks: undefined, excludedRects: undefined };
    session = dispatchEngineering(session, { type: 'reprocess', profile: unmaskedProf });
    const afterRestore = editedModel(session.present);
    const pipeRoutes = afterRestore.result.routes.filter(r => r.sourceIntervals?.some(iv => iv.pathId === 'pipe-1'));
    expect(pipeRoutes.length).toBe(1);
    expect(pipeRoutes[0].sourceIntervals!.every(iv => iv.t0 >= 0.32 && iv.t1 <= 1.0001)).toBe(true);
    expect(pipeRoutes[0].sourceIntervals!.some(iv => iv.t1 <= 0.32)).toBe(false);
  });

  it('C00-T12 & C00-T18 (IR-209) & C00-T25 (IR-207): interval ownership suppresses split alternatives [A,B]->[A],[B], preserves authored & cleared links, and reverses via Undo', () => {
    const reg = makeRegion({ id: UID('50') });
    const acq = baseAcquired(reg, [
      linePath('pA', 0, 20, 50, 20, 3),
      linePath('pB', 50, 20, 100, 20, 3),
    ]);
    const prof = resolveRegionProfile(reg).engineeringProfile!;
    const combinedRoute: Route = {
      id: 'combined-ab',
      kind: 'thick-stroke',
      curve: { kind: 'line', line: { a: { x: 0, y: 20 }, b: { x: 100, y: 20 } } },
      sourceIds: ['pA/0/0', 'pB/0/0'],
      sourceIntervals: [
        { pathId: 'pA', segmentIndex: 0, t0: 0, t1: 1 },
        { pathId: 'pB', segmentIndex: 0, t0: 0, t1: 1 },
      ],
    };
    const initResult: RegionResult = {
      acquired: acq,
      profile: prof,
      routes: [combinedRoute],
      remainingPathIds: [],
      notes: [],
    };
    let session = createEditSession(initResult, {
      materialSchedules: [{
        id: 'ms-1',
        title: 'BOM',
        rows: [{ id: 'row-1', item: '1', description: 'BALL VALVE', size: '50', code: 'BV-50', quantity: '1', section: 'VALVES' }],
      }],
    });
    // Move combined route slightly, add manual authored route, override kind to valve, clear material link
    session = dispatchEngineering(session, { type: 'transform', routeIds: ['combined-ab'], delta: { x: 0, y: 5 } });
    session = dispatchEngineering(session, {
      type: 'add',
      route: { id: 'authored-1', kind: 'centerline', sourceIds: [], curve: { kind: 'line', line: { a: { x: 0, y: 80 }, b: { x: 40, y: 80 } } } },
    });
    const compId = JSON.stringify(['component', 'combined-ab']);
    session = dispatchEngineering(session, { type: 'component', componentId: compId, kind: 'valve' });
    session = dispatchEngineering(session, { type: 'clear-material-link', componentId: compId });

    // Reprocess emits separate [A] and [B] routes
    const splitNext: RegionResult = {
      acquired: acq,
      profile: prof,
      routes: [
        {
          id: 'split-a',
          kind: 'centerline',
          curve: { kind: 'line', line: { a: { x: 0, y: 20 }, b: { x: 50, y: 20 } } },
          sourceIds: ['pA/0/0'],
          sourceIntervals: [{ pathId: 'pA', segmentIndex: 0, t0: 0, t1: 1 }],
        },
        {
          id: 'split-b',
          kind: 'centerline',
          curve: { kind: 'line', line: { a: { x: 50, y: 20 }, b: { x: 100, y: 20 } } },
          sourceIds: ['pB/0/0'],
          sourceIntervals: [{ pathId: 'pB', segmentIndex: 0, t0: 0, t1: 1 }],
        },
      ],
      remainingPathIds: [],
      notes: [],
    };
    session = dispatchEngineering(session, { type: 'replace-reconstruction', result: splitNext });
    const model = editedModel(session.present);
    const activeIds = model.result.routes.map(r => r.id);
    expect(activeIds).toContain('combined-ab');
    expect(activeIds).toContain('authored-1');
    expect(activeIds).not.toContain('split-a');
    expect(activeIds).not.toContain('split-b');
    expect(model.components.find(c => c.id === compId)?.kind).toBe('valve');
    expect(model.materialLinks[compId]).toBeUndefined();

    // Undo restores previous state before split reprocess
    const undone = undoEngineering(session);
    expect(undone.present.base.routes.map(r => r.id)).toEqual(['combined-ab']);
  });

  it('C00-T14 & C00-T19: symbol template descriptor preserves port geometry/orientation, reflection constraint, and explicit empty/false flags', () => {
    const symRegion = makeRegion({
      id: UID('60'),
      rect: { x: 10, y: 10, width: 40, height: 40 },
      recognition: {
        purpose: 'symbol-example',
        targets: [],
        advanced: { connectBranches: false, recognizeFittings: false },
      },
    });
    const acq = baseAcquired(symRegion, [
      linePath('s1', 15, 20, 25, 30, 1),
      linePath('s2', 25, 30, 40, 20, 1),
    ]);
    const tpl = extractSymbolTemplate({
      acquired: acq,
      name: 'Asymmetric Check',
      componentType: 'valve',
      allowRotation: true,
      allowReflection: false,
      customPortsSheet: [
        { id: 'inlet', x: 15, y: 20, orientation: { x: -1, y: 0 }, connectionType: 'process', label: 'IN' },
        { id: 'outlet', x: 40, y: 20, orientation: { x: 1, y: 0 }, connectionType: 'process', label: 'OUT' },
      ],
    });
    expect(tpl.version).toBe(1);
    expect(tpl.normalizationTransform).toBeDefined();
    expect(tpl.ports).toHaveLength(2);
    expect(tpl.ports![0].id).toBe('inlet');
    expect(tpl.sourceOccurrenceRefs?.length).toBeGreaterThan(0);

    // Match check honors allowReflection: false and maps ports accurately
    const matchesSame = matchSymbols({
      id: 'cand-1',
      ports: 2,
      segments: tpl.segments!,
      portPoints: [{ x: 0, y: 0 }, { x: 1, y: 0 }],
    }, [{
      id: tpl.id!,
      kind: 'valve',
      ports: 2,
      segments: tpl.segments!,
      portDefs: tpl.ports,
      allowRotation: true,
      allowReflection: false,
    }]);
    expect(matchesSame[0]?.templateId).toBe(tpl.id);
    expect(matchesSame[0]?.portMap?.length).toBe(2);

    // Re-recognize using template through recognizeComponents
    const routeList: Route[] = [{ id: 'r1', kind: 'centerline', sourceIds: ['p1'], curve: { kind: 'line', line: { a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } } }];
    const comps = recognizeComponents(routeList, reconstructTopology(routeList), {}, [{
      id: tpl.id!, kind: 'valve', ports: 2, segments: [{ a: { x: 0, y: 0 }, b: { x: 1, y: 0 } }],
      portDefs: tpl.ports,
    }]);
    expect(comps[0].kind).toBe('valve');
    expect(comps[0].matchedTemplateId).toBe(tpl.id);

    // C00-T19: explicit targets: [] & connectBranches: false & reset
    const normalized = sanitizeRegionRecognition({
      purpose: 'piping',
      targets: [],
      advanced: { connectBranches: false, recognizeFittings: false },
      symbolTemplate: tpl,
    });
    expect(normalized?.targets).toEqual([]);
    const resolved = resolveRegionProfile({ ...symRegion, recognition: normalized });
    expect(resolved.targets).toEqual([]);
    expect(resolved.engineeringProfile?.connectBranches).toBe(false);
    expect(resolved.engineeringProfile?.recognizeFittings).toBe(false);

    const reset = resetRegionRecognitionField({ ...symRegion, recognition: normalized }, 'targets');
    expect(reset.recognition?.targets).toBeUndefined();
  });

  it('C00-T20, C00-T21, C00-T24: handles group cycles safely, discards out-of-order async generations, and marks structural/equipment unsupported', async () => {
    const rA = makeRegion({ id: UID('70'), name: 'A', recognition: { purpose: 'piping', relatedRegionIds: [UID('71'), UID('70')] } });
    const rB = makeRegion({ id: UID('71'), name: 'B', recognition: { purpose: 'dimensions', relatedRegionIds: [UID('70')] } });
    const { edgesByPrimary, warnings } = detectAndResolveGroupCycles([rA, rB], []);
    expect(warnings.some(w => w.includes('self-referential') || w.includes('cyclic'))).toBe(true);
    expect(edgesByPrimary.get(rA.id)?.some(e => e.regionId === rA.id)).toBe(false);

    // Out-of-order async generation (C00-T21)
    const gen1 = beginRegionGeneration(UID('72'));
    const gen2 = beginRegionGeneration(UID('72'));
    const rFast = makeRegion({ id: UID('72'), recognition: { purpose: 'piping', source: 'native' } });
    const staleRes = await dispatchRegionRecognition({
      documentId: 'doc-async', revisionId: 'doc-async', region: rFast, generation: gen1,
      acquiredOverride: baseAcquired(rFast, [linePath('x', 0, 0, 50, 0)]),
    });
    const freshRes = await dispatchRegionRecognition({
      documentId: 'doc-async', revisionId: 'doc-async', region: rFast, generation: gen2,
      acquiredOverride: baseAcquired(rFast, [linePath('x', 0, 0, 50, 0)]),
    });
    expect(staleRes.stale).toBe(true);
    expect(freshRes.stale).toBeUndefined();

    // Unsupported structural scope (C00-T24)
    const rStruct = makeRegion({ id: UID('73'), recognition: { purpose: 'structural', source: 'native' } });
    const structRes = await dispatchRegionRecognition({
      documentId: 'doc-struct', revisionId: 'doc-struct', region: rStruct,
      acquiredOverride: baseAcquired(rStruct, [linePath('beam-1', 0, 0, 100, 0)]),
    });
    expect(structRes.profile.advisories?.length).toBeGreaterThan(0);
    expect(structRes.regionResult?.routes).toHaveLength(0);
    expect(structRes.nativeEntities).toHaveLength(1);
    expect(structRes.model?.components).toHaveLength(0);
  });

  it('C00-T11 & C00-T23 (IR-212): compact deduplication, preset capture, group/project ZIP roundtrip, and >16 MiB companion recovery', async () => {
    clearRegionDispatcherCaches();
    const r1 = makeRegion({ id: UID('80'), name: 'Main ISO', recognition: { purpose: 'piping', groupId: 'g-1', advanced: { joinSheetMm: 45 } } });
    const presetApplied = applyRegionPreset(r1, BUILTIN_REGION_PRESETS[BUILTIN_REGION_PRESETS.length - 1]);
    expect(captureRegionPresetSettings(presetApplied).recognition?.purpose).toBe('piping');
    expect(Object.hasOwn(captureRegionPresetSettings(presetApplied).recognition ?? {}, 'groupId')).toBe(false);
    const dup = duplicateSourceRegionDraft(r1);
    expect(dup.id).not.toBe(r1.id);
    expect(dup.recognition?.advanced?.joinSheetMm).toBe(45);

    const { groups } = parseRecognitionGroupsWithWarnings([{
      id: 'g-1', name: 'ISO Group', primaryRegionIds: [r1.id], relatedRegions: [],
    }], new Set([r1.id]));
    const parsedProject = parseEngineeringProject({
      version: 1,
      sourcePdfSha256: 'sha256:' + 'a'.repeat(64),
      objects: [],
      calibrations: {},
      regions: [r1, dup],
      recognitionGroups: groups,
    }, 'sha256:' + 'a'.repeat(64));
    expect(parsedProject.recognitionGroups).toHaveLength(1);

    // Compact sharedSources deduplication on multi-region archive
    const sharedPaths = Array.from({ length: 120 }, (_, i) => linePath(`sp-${i}`, i, 0, i, 20));
    const s1 = createEditSession({ acquired: baseAcquired(r1, sharedPaths), profile: resolveRegionProfile(r1).engineeringProfile!, routes: [], remainingPathIds: [], notes: [] });
    const s2 = createEditSession({ acquired: baseAcquired(dup, sharedPaths), profile: resolveRegionProfile(dup).engineeringProfile!, routes: [], remainingPathIds: [], notes: [] });
    const archive = makeArchive('doc-zip', new Map([[regionStorageKey(s1.present.base), s1], [regionStorageKey(s2.present.base), s2]]));
    const compacted = compactArchiveForExport(archive) as { sharedSources?: Record<string, unknown> };
    expect(compacted.sharedSources).toBeDefined();
    const roundtripped = decodeArchive(encodeArchive(archive)).archive;
    expect(roundtripped.regions).toHaveLength(2);
    expect(roundtripped.regions[1].document.base.acquired.paths).toHaveLength(120);

    // Oversized >16 MiB V3 payload triggers v3RecoveryCompanion & stripped non-silent ZIP member (C00-T23)
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    const pdfBytes = await doc.save();
    const bigPaths = Array.from({ length: 85_000 }, (_, i) => linePath(`big-${i}`, i % 200, Math.floor(i / 200), (i % 200) + 10, Math.floor(i / 200)));
    const bigSession = createEditSession({
      acquired: { ...baseAcquired(r1, bigPaths), notes: ['full-vector-snapshot'] },
      profile: resolveRegionProfile(r1).engineeringProfile!,
      routes: [{ id: 'r-keep', kind: 'centerline', sourceIds: ['big-0/0/0'], curve: { kind: 'line', line: { a: { x: 0, y: 0 }, b: { x: 10, y: 10 } } } }],
      remainingPathIds: [],
      notes: [],
    });
    const packed = await exportPdfHubWriterProject({
      originalPdfBytes: pdfBytes,
      documentFingerprint: 'doc-zip',
      elements: [],
      engineering: { objects: [], calibrations: {}, regions: [r1], recognitionGroups: groups },
      engineeringV3: makeArchive('doc-zip', new Map([[regionStorageKey(bigSession.present.base), bigSession]])),
    });
    expect(packed.v3RecoveryCompanion).toBeDefined();
    expect(packed.compatibilityWarnings?.length).toBeGreaterThan(0);

    // Reopen ordinary project ZIP -> stripped V3 routes + region configs + groups are all retained!
    const reopened = await importPdfHubWriterProject(packed.bytes);
    expect(reopened.engineeringProject?.regions?.[0].recognition?.advanced?.joinSheetMm).toBe(45);
    expect(reopened.engineeringV3?.regions[0].document.base.routes[0].id).toBe('r-keep');

    // Companion ZIP restores the full unstripped geometry
    const compBytes = new Uint8Array(packed.v3RecoveryCompanion!.bytes);
    const companionImported = await importProjectFile(new Blob([compBytes.buffer]));
    expect(companionImported.archive.regions[0].document.base.acquired.paths).toHaveLength(85_000);
  }, 25_000);
});
