import { describe, expect, it } from 'vitest';
import { createEditSession, dispatchEngineering, editableRoutes, redoEngineering, undoEngineering } from './editing';
import { profileForRegion, type AcquiredRegion, type RegionResult, type Route } from './contracts';
import {
  buildMixedCopyCommand,
  buildMixedDeleteCommand,
  buildMixedTransformCommand,
  projectUnifiedCad,
} from './unifiedCad';
import { draftNativePath, materializeNativePath, nativeContentPath } from '../engineering-canvas/nativePaths';
import { makeStandaloneCad } from '../engineering-canvas/standaloneDocument';
import { migrateLegacyStandaloneCad } from './standalone';
import { nativeExtrusionProfile } from '../engineering-canvas/nativeExtrusion';
import { expandBounds, pathGeometryBounds } from '../engineering-canvas/pathBounds';
import type { CadPathEdit } from '../cad-geometry/cadProjectCodec';

const p = (x: number, y: number) => ({ x, y });

const routeWithInterval = (id: string, x0: number, y0: number, x1: number, y1: number): Route => ({
  id,
  kind: 'centerline',
  sourceIds: ['src-' + id],
  sourceIntervals: [{ pathId: 'src-' + id, segmentIndex: 0, t0: 0, t1: 1 }],
  curve: { kind: 'line', line: { a: p(x0, y0), b: p(x1, y1) } },
});

function baseResult(routes: Route[]): RegionResult {
  const acquired: AcquiredRegion = {
    input: {
      documentId: 'doc-c01',
      revision: 'rev-1',
      region: { id: 'r1', name: 'R1', pageNumber: 1, view: 'plan', scale: 'scaled', lines: 'centerline', rect: { x: 0, y: 0, width: 400, height: 300 } },
    },
    paths: [],
    text: [],
    ocr: [],
    raster: [],
    notes: [],
  };
  return { acquired, routes, profile: profileForRegion(acquired.input.region), remainingPathIds: [], notes: [] };
}

describe('C01 Unified CAD & V2 feature incorporation', () => {
  it('applies atomic mixed transforms, copies, and deletions across engineering routes and native text/table content', async () => {
    const initial = createEditSession(baseResult([routeWithInterval('r1', 20, 20, 120, 20)]));
    const textEdit: CadPathEdit = {
      pathId: 'cad-local-path-1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      pageNumber: 1,
      pathSha256: 'sha256:' + 'a'.repeat(64),
      x: 0,
      y: 0,
      hidden: false,
      native: nativeContentPath({ kind: 'text', matrix: [1, 0, 0, 1, 50, 50], width: 60, height: 14, text: 'NOTE A' }),
      nativeOrder: 0,
    };
    const withText = dispatchEngineering(initial, { type: 'native-transaction', commands: [{ id: textEdit.pathId, after: textEdit }] });

    const moveCmd = buildMixedTransformCommand(withText.present, ['r1'], [textEdit.pathId], { delta: p(15, 25), connected: true });
    expect(moveCmd).not.toBeNull();
    const moved = dispatchEngineering(withText, moveCmd!);
    expect(editableRoutes(moved.present)[0].curve).toEqual(routeWithInterval('r1', 35, 45, 135, 45).curve);
    expect(moved.present.cadEdits?.[textEdit.pathId].x).toBe(15);
    expect(moved.present.cadEdits?.[textEdit.pathId].y).toBe(25);

    const copyCmd = await buildMixedCopyCommand(moved.present, ['r1'], [textEdit.pathId], p(0, 40));
    expect(copyCmd).not.toBeNull();
    const copied = dispatchEngineering(moved, copyCmd!);
    expect(editableRoutes(copied.present)).toHaveLength(2);
    expect(Object.keys(copied.present.cadEdits ?? {})).toHaveLength(2);

    const delCmd = buildMixedDeleteCommand(copied.present, ['r1'], [textEdit.pathId]);
    expect(delCmd).not.toBeNull();
    const deleted = dispatchEngineering(copied, delCmd!);
    expect(editableRoutes(deleted.present)).toHaveLength(1);
    expect(Object.keys(deleted.present.cadEdits ?? {})).toHaveLength(1);

    // Undo restores both route and text atomically
    expect(editableRoutes(undoEngineering(deleted).present)).toHaveLength(2);
    expect(Object.keys(undoEngineering(deleted).present.cadEdits ?? {})).toHaveLength(2);
  });

  it('tracks calibration inside EditSession undo/redo history', () => {
    const initial = createEditSession(baseResult([routeWithInterval('r1', 10, 10, 110, 10)]));
    const calibrated = dispatchEngineering(initial, { type: 'calibrate', mmPerPt: 2.5, scale: 'scaled' });
    expect(calibrated.present.options.spatial?.mmPerPt).toBe(2.5);
    const second = dispatchEngineering(calibrated, { type: 'calibrate', mmPerPt: 4.0 });
    expect(second.present.options.spatial?.mmPerPt).toBe(4.0);
    expect(undoEngineering(second).present.options.spatial?.mmPerPt).toBe(2.5);
    expect(redoEngineering(undoEngineering(second)).present.options.spatial?.mmPerPt).toBe(4.0);
    expect(undoEngineering(undoEngineering(second)).present.options.spatial?.mmPerPt).toBeUndefined();
  });

  it('preserves and slices sourceIntervals across native split and strips them on copy', () => {
    const initial = createEditSession(baseResult([routeWithInterval('r1', 0, 0, 100, 0)]));
    const [rEdit] = projectUnifiedCad(initial.present).edits;
    // Split at midpoint x=50 into two segments via native transaction
    const leftNative = draftNativePath('line', [p(0, 0), p(50, 0)]);
    const rightNative = draftNativePath('line', [p(50, 0), p(100, 0)]);
    const multiNative = { ...leftNative, subpaths: [...leftNative.subpaths, ...rightNative.subpaths] };
    const split = dispatchEngineering(initial, {
      type: 'native-transaction',
      intent: { kind: 'split', sources: ['r1'] },
      commands: [{ id: 'r1', before: rEdit, after: { ...rEdit, native: multiNative } }],
    });
    const routes = editableRoutes(split.present);
    expect(routes).toHaveLength(2);
    expect(routes[0].sourceIntervals?.[0].t0).toBeCloseTo(0, 4);
    expect(routes[0].sourceIntervals?.[0].t1).toBeCloseTo(0.5, 4);
    expect(routes[1].sourceIntervals?.[0].t0).toBeCloseTo(0.5, 4);
    expect(routes[1].sourceIntervals?.[0].t1).toBeCloseTo(1, 4);

    // Native copy must NOT inherit sourceIntervals
    const [part0] = projectUnifiedCad(split.present).edits;
    const copyEdit: CadPathEdit = {
      ...part0,
      pathId: 'cad-local-path-1-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      x: 0,
      y: 20,
    };
    const copied = dispatchEngineering(split, {
      type: 'native-transaction',
      intent: { kind: 'copy', sources: [part0.pathId] },
      commands: [{ id: copyEdit.pathId, after: copyEdit }],
    });
    const cloned = editableRoutes(copied.present).find((r) => r.id === copyEdit.pathId);
    expect(cloned).toBeDefined();
    expect(cloned?.sourceIntervals).toBeUndefined();
  });

  it('migrates legacy standalone .pdfhub.cad JSON payloads into V3 EditSession and supports profile extrusion', () => {
    const sheet = {
      id: 'sheet-1',
      title: 'Test Sheet',
      width: 600,
      height: 400,
      calibration: { scaleRatio: 50, unit: 'mm' as const, precision: 1 },
      grid: true,
      snap: true,
    };
    const rectEdit: CadPathEdit = {
      pathId: 'cad-local-path-1-cccccccccccccccccccccccccccccccc',
      pageNumber: 1,
      pathSha256: 'sha256:' + 'c'.repeat(64),
      x: 0,
      y: 0,
      hidden: false,
      native: draftNativePath('rectangle', [p(40, 40), p(140, 120)]),
      nativeOrder: 0,
    };
    const legacyFile = makeStandaloneCad(sheet, [rectEdit]);
    const res = migrateLegacyStandaloneCad(sheet, legacyFile);
    expect(res.compatible).toBe(true);
    expect(res.session?.present.cadEdits?.[rectEdit.pathId]).toBeDefined();
    expect(res.session?.present.options.spatial?.mmPerPt).toBeCloseTo((50 * 25.4) / 72, 6);

    const mismatch = migrateLegacyStandaloneCad({ ...sheet, width: 800 }, legacyFile);
    expect(mismatch.compatible).toBe(false);

    // Closed native CAD profile feeds directly into nativeExtrusionProfile without errors
    const shape = materializeNativePath(rectEdit.pathId, rectEdit.native!);
    const bounds = expandBounds(pathGeometryBounds(shape)!, 1);
    const extruded = nativeExtrusionProfile({ shape, renderShape: shape, dx: 0, dy: 0, bounds, order: 0 }, { x: 0, y: 0, width: 600, height: 400 });
    expect(extruded.loop.edgeIds).toEqual([rectEdit.pathId]);
  });
});
