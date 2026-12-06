import { describe, expect, it } from 'vitest';
import type { CadHarvestedPath, Point2D } from '../cad-geometry/types';
import { profileForRegion, type AcquiredRegion, type CurvePiece, type RegionProfile, type Route } from './contracts';
import { reconcileDuplicatePieces, SpatialEnvelopeGrid } from './geometry';
import { clusterStrokeFamilies } from './network';
import { consolidateFragmentedLines } from './boundaryChains';
import { consolidateChordArcs } from './chordArcs';
import { reconcile } from './representation';
import { medialRoutes } from './medial';
import { reconstructRegion } from './reconstruct';
import { suggestRegionProfile } from './regionProfile';

const p = (x: number, y: number): Point2D => ({ x, y });

const linePath = (id: string, a: Point2D, b: Point2D, strokeWidth = 1, layerName?: string): CadHarvestedPath => ({
  id,
  strokeWidth,
  paintingOp: 'stroke',
  ...(layerName ? { layerName } : {}),
  subpaths: [{ points: [a, b], isClosed: false, operations: [{ type: 'move', point: a }, { type: 'line', point: b }] }],
});

const linePiece = (id: string, pathId: string, a: Point2D, b: Point2D, strokeWidth = 1, layer?: string): CurvePiece => ({
  id,
  pathId,
  curve: { kind: 'line', line: { a, b } },
  strokeWidth,
  style: JSON.stringify([layer, '#000', undefined, strokeWidth]),
  paint: 'stroke',
  closed: false,
  clipped: false,
  dashed: false,
  layer,
  interval: { pathId, segmentIndex: 0, t0: 0, t1: 1 },
});

function makeScene(paths: CadHarvestedPath[], view: 'isometric' | 'plan' | 'elevation' = 'plan'): AcquiredRegion {
  return {
    input: {
      documentId: 'doc-c02',
      revision: 'rev-1',
      region: { id: 'reg-1', name: 'Region 1', pageNumber: 1, view, scale: 'nts', lines: 'unknown', rect: { x: 0, y: 0, width: 800, height: 600 } },
    },
    paths,
    text: [],
    ocr: [],
    raster: [],
    notes: [],
  };
}

describe('C02 Geometry normalization, clustering, consolidation, and profile heuristics', () => {
  it('reconciles exact and subsumed duplicate plotter strokes while preserving memberIntervals', () => {
    const a = linePiece('p1/0/0', 'p1', p(10, 20), p(110, 20), 1.0);
    const exactDup = linePiece('p2/0/0', 'p2', p(110, 20.1), p(10, 20.1), 1.0);
    const subsumed = linePiece('p3/0/0', 'p3', p(30, 20.05), p(80, 20.05), 1.0);
    const distinctParallel = linePiece('p4/0/0', 'p4', p(10, 26), p(110, 26), 1.0);

    const out = reconcileDuplicatePieces([a, exactDup, subsumed, distinctParallel], 0.35);
    expect(out).toHaveLength(2);
    expect(out[0].memberIds).toEqual(['p1/0/0', 'p2/0/0', 'p3/0/0']);
    expect(out[0].memberIntervals).toHaveLength(3);
  });

  it('adaptively clusters non-hardcoded stroke families across Plan and Elevation drawings', () => {
    // 0.35 pt drafting clutter vs 0.90 pt connected pipe network (both below hardcoded 2.0 pt!)
    const planScene = makeScene(
      [
        linePath('pipe1', p(20, 40), p(120, 40), 0.9),
        linePath('pipe2', p(120, 40), p(120, 140), 0.9),
        linePath('pipe3', p(120, 140), p(240, 140), 0.9),
        linePath('pipe4', p(240, 140), p(240, 200), 0.9),
        ...Array.from({ length: 12 }, (_, i) => linePath(`thin-${i}`, p(20, 260 + i * 5), p(200, 260 + i * 5), 0.35)),
      ],
      'plan',
    );
    const profile = profileForRegion(planScene.input.region);
    const result = reconstructRegion(planScene, profile);
    expect(result.routes).toHaveLength(4);
    expect(result.routes.every((r) => r.graphicalWidthPt === 0.9)).toBe(true);
    expect(result.remainingPathIds).toContain('thin-0');

    const pieces = planScene.paths.map((pth) => {
      const s = pth.subpaths[0].points;
      return linePiece(pth.id + '/0/0', pth.id, s[0], s[1], pth.strokeWidth);
    });
    const clustered = clusterStrokeFamilies(pieces, profile);
    expect(clustered).toBeDefined();
    expect(clustered!.thresholdPt).toBeGreaterThan(0.35);
    expect(clustered!.thresholdPt).toBeLessThan(0.9);
  });

  it('consolidates fragmented collinear straight lines across different PDF paths separated by small gaps without crossing obstacles', () => {
    const profile: RegionProfile = {
      view: 'plan',
      representation: 'centerline',
      source: 'native',
      scale: 'nts',
      tolerancePt: 0.35,
      minPairWidthPt: 1,
      maxPairWidthPt: 50,
      thickStrokePt: 2,
    };
    // Three collinear segments with 0.9 pt gaps across different pathIds -> merges cleanly
    const s1 = linePiece('a/0/0', 'a', p(10, 50), p(50, 50), 1.0);
    const s2 = linePiece('b/0/0', 'b', p(50.9, 50), p(90, 50), 1.0);
    const s3 = linePiece('c/0/0', 'c', p(90.8, 50), p(140, 50), 1.0);
    const consolidated = consolidateFragmentedLines([s1, s2, s3], profile);
    expect(consolidated).toHaveLength(1);
    expect(consolidated[0].curve.kind).toBe('line');
    if (consolidated[0].curve.kind === 'line') {
      expect(consolidated[0].curve.line.a.x).toBeCloseTo(10, 4);
      expect(consolidated[0].curve.line.b.x).toBeCloseTo(140, 4);
    }
    expect(consolidated[0].memberIntervals).toHaveLength(3);

    // When an exclusion mask sits inside a gap, never bridge across it
    const guarded = consolidateFragmentedLines([s1, s2], {
      ...profile,
      excludedRects: [{ x: 49.5, y: 45, width: 2, height: 10 }],
    });
    expect(guarded).toHaveLength(2);
  });

  it('consolidates sampled circular chord arcs across multiple PDF paths without smoothing sharp corners', () => {
    const profile: RegionProfile = {
      view: 'isometric',
      representation: 'centerline',
      source: 'native',
      scale: 'nts',
      tolerancePt: 0.35,
      minPairWidthPt: 1,
      maxPairWidthPt: 50,
      thickStrokePt: 1,
    };
    // Straight pipe stem + 8 separate PDF-path arc chords (90-deg curve) + sharp 90-deg corner elsewhere
    const arcPts = Array.from({ length: 9 }, (_, i) =>
      p(100 + 20 * Math.cos((i * Math.PI) / 16), 100 + 20 * Math.sin((i * Math.PI) / 16)),
    );
    const stem = linePiece('stem/0/0', 'stem', p(120, 40), arcPts[0], 1.5);
    const chords = arcPts.slice(1).map((pt, i) => linePiece(`arc-${i}/0/0`, `arc-${i}`, arcPts[i], pt, 1.5));
    const sharpA = linePiece('sharp-a/0/0', 'sharp-a', p(10, 10), p(40, 10), 1.5);
    const sharpB = linePiece('sharp-b/0/0', 'sharp-b', p(40, 10), p(40, 40), 1.5);

    const out = consolidateChordArcs([stem, ...chords, sharpA, sharpB], profile);
    const arcs = out.filter((piece) => piece.curve.kind === 'ellipse');
    const lines = out.filter((piece) => piece.curve.kind === 'line');
    expect(arcs).toHaveLength(1);
    expect(arcs[0].memberIds).toHaveLength(8);
    expect(arcs[0].memberIntervals).toHaveLength(8);
    expect(lines.length).toBeGreaterThanOrEqual(3); // stem + sharpA + sharpB intact
  });

  it('reconciles overlapping raster traces against wide vector double-wall pipes and blocks duplicate medial traces', () => {
    const primary: Route[] = [
      {
        id: 'od-1',
        kind: 'paired-boundary',
        graphicalWidthPt: 8,
        sourceIds: ['w1', 'w2'],
        sourceIntervals: [{ pathId: 'w1', segmentIndex: 0, t0: 0, t1: 1 }],
        curve: { kind: 'line', line: { a: p(20, 50), b: p(180, 50) } },
      },
    ];
    // Raster trace offset 1.8 pt within the 8 pt pipe corridor
    const raster: Route[] = [
      {
        id: 'raster/0',
        kind: 'raster-stroke',
        graphicalWidthPt: 2,
        sourceIds: ['raster/0'],
        sourceIntervals: [{ pathId: 'raster/0', segmentIndex: 0, t0: 0, t1: 1 }],
        curve: { kind: 'line', line: { a: p(20, 51.8), b: p(180, 51.8) } },
      },
    ];
    const merged = reconcile(primary, raster, 0.35);
    expect(merged).toHaveLength(1);
    expect(merged[0].sourceIds).toContain('raster/0');

    // Filled polygon already paired via pairBoundaries does not duplicate in medialRoutes
    const filledPath: CadHarvestedPath = {
      id: 'fill-rect',
      strokeWidth: 0,
      paintingOp: 'fill',
      subpaths: [
        {
          isClosed: true,
          points: [p(20, 46), p(180, 46), p(180, 54), p(20, 54)],
          operations: [
            { type: 'move', point: p(20, 46) },
            { type: 'line', point: p(180, 46) },
            { type: 'line', point: p(180, 54) },
            { type: 'line', point: p(20, 54) },
            { type: 'close' },
          ],
        },
      ],
    };
    const fPieces = [
      linePiece('fill-rect/0/0', 'fill-rect', p(20, 46), p(180, 46), 0),
      linePiece('fill-rect/0/2', 'fill-rect', p(180, 54), p(20, 54), 0),
    ];
    const dupPaired: Route[] = [{ ...primary[0], sourceIds: ['fill-rect/0/0', 'fill-rect/0/2'] }];
    const med = medialRoutes([filledPath], fPieces, profileForRegion(makeScene([]).input.region), { x: 0, y: 0, width: 300, height: 200 }, dupPaired);
    expect(med).toHaveLength(0);
  });

  it('avoids false material-table suggestions on bordered piping/PEFS sheets while still detecting genuine ruled tables', () => {
    // Border frame + isometric diagonals -> piping + isometric
    const isoBorder: CadHarvestedPath[] = [
      linePath('b1', p(10, 10), p(790, 10), 0.5),
      linePath('b2', p(10, 590), p(790, 590), 0.5),
      linePath('b3', p(10, 540), p(790, 540), 0.5),
      linePath('b4', p(10, 565), p(790, 565), 0.5),
      linePath('v1', p(10, 10), p(10, 590), 0.5),
      linePath('v2', p(790, 10), p(790, 590), 0.5),
      linePath('v3', p(600, 540), p(600, 590), 0.5),
      linePath('i1', p(100, 300), p(220, 230), 1.8),
      linePath('i2', p(220, 230), p(340, 300), 1.8),
      linePath('i3', p(340, 300), p(460, 230), 1.8),
      linePath('i4', p(460, 230), p(560, 290), 1.8),
    ];
    const isoGuess = suggestRegionProfile({ paths: isoBorder, text: [] });
    expect(isoGuess.purpose).toBe('piping');
    expect(isoGuess.view).toBe('isometric');

    // Genuine ruled BOM table -> material-table
    const tablePaths: CadHarvestedPath[] = [
      ...[100, 120, 140, 160, 180].map((y, i) => linePath(`row-${i}`, p(50, y), p(350, y), 0.5)),
      ...[50, 150, 250, 350].map((x, i) => linePath(`col-${i}`, p(x, 100), p(x, 180), 0.5)),
    ];
    expect(suggestRegionProfile({ paths: tablePaths, text: [] }).purpose).toBe('material-table');
  });

  it('does not count geometrically closed instrument outlines as open isometric strokes',()=>{
    const diamond=(id:string,x:number):CadHarvestedPath=>{
      const points=[p(x,0),p(x+10,10),p(x,20),p(x-10,10),p(x,0)];
      return {id,strokeWidth:1,paintingOp:'stroke',subpaths:[{
        points,isClosed:false,operations:points.map((point,i)=>i?{type:'line',point}:{type:'move',point}),
      }]};
    };
    const paths=[diamond('a',40),diamond('b',90),linePath('c',p(10,35),p(100,35)),linePath('d',p(10,45),p(100,45))];
    expect(suggestRegionProfile({paths}).purpose).toBe('unknown');
    expect(suggestRegionProfile({paths,text:[{text:'PT-101  PT-102'}]}).purpose).toBe('schematic');
    expect(suggestRegionProfile({paths,text:[{text:'PT-101  PT-101'}]}).purpose).toBe('unknown');
  });

  it('executes SpatialEnvelopeGrid and reconcile quickly over 2,000 routes without quadratic stall', () => {
    const grid = new SpatialEnvelopeGrid<number>(20);
    const routes: Route[] = [];
    for (let i = 0; i < 2000; i++) {
      const y = (i % 100) * 10;
      const x = Math.floor(i / 100) * 25;
      const box = { x, y, width: 20, height: 1 };
      grid.insert(i, box);
      routes.push({ id: 'r-' + i, kind: 'centerline', sourceIds: ['s-' + i], curve: { kind: 'line', line: { a: p(x, y), b: p(x + 20, y) } } });
    }
    const t0 = performance.now();
    const out = reconcile(routes.slice(0, 1000), routes.slice(1000), 0.35);
    const elapsed = performance.now() - t0;
    expect(out).toHaveLength(2000);
    expect(elapsed).toBeLessThan(250);
  });
});
