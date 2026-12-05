import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { CadPathEdit } from '@/core/cad-geometry/cadProjectCodec';
import { materializeNativePath } from '@/core/engineering-canvas/nativePaths';
import { transformNativePath } from '@/core/engineering-canvas/pathTransforms';
import type { Route } from '@/core/engineering-v3/contracts';
import type { SceneRect } from '@/core/cad-geometry/sourceScene';
import type { CadHarvestedPath, Point2D } from '@/core/cad-geometry/types';
import { routeToNativePath, extentForPaths } from '@/core/engineering-v3/canvasProjection';
import {
  cachedPath,
  drawSourcePath,
  hitTestSourcePath,
  prepareSurface,
  syncContentImages,
  type CachedPath,
} from '@/core/engineering-canvas/canvasPrimitives';
import { expandBounds, pathGeometryBounds } from '@/core/engineering-canvas/pathBounds';
import { snapPathPoint } from '@/core/engineering-canvas/pathSnap';
import { pointAt } from '@/core/engineering-v3/geometry';
import { NativePathScene } from '@/core/engineering-canvas/pathScene';
import { WeightedCache } from '@/core/engineering-canvas/weightedCache';
import { insidePlan } from '@/core/scaled-plan/planCalibration';

const noPlacements = new Map<string, import('@/core/engineering-canvas/pathScene').PathPlacement>();
const DEFAULT_GRID_STEP_PT = (72 / 25.4) * 5;

function clampToRect(p: Point2D, r: SceneRect): Point2D {
  return {
    x: Math.max(r.x, Math.min(r.x + r.width, p.x)),
    y: Math.max(r.y, Math.min(r.y + r.height, p.y)),
  };
}

function snapToGrid(p: Point2D, stepPt: number, region: SceneRect): Point2D {
  if (!(stepPt > 0) || !Number.isFinite(stepPt)) return p;
  return clampToRect(
    {
      x: region.x + Math.round((p.x - region.x) / stepPt) * stepPt,
      y: region.y + Math.round((p.y - region.y) / stepPt) * stepPt,
    },
    region,
  );
}

function mergeBounds(boxes: readonly (SceneRect | undefined)[]): SceneRect | undefined {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of boxes) {
    if (!b) continue;
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  return Number.isFinite(minX) ? { x: minX, y: minY, width: Math.max(1e-3, maxX - minX), height: Math.max(1e-3, maxY - minY) } : undefined;
}

export default function V3Viewport({
  routes,
  nativeEdits,
  remainingPaths,
  remainingPathIds,
  region,
  reference,
  pageWidth,
  pageHeight,
  selected,
  mmPerPt,
  onSelect,
  onMove,
  onDraw,
  onLocate,
  onApplyCalibration,
}: {
  routes: readonly Route[];
  nativeEdits: readonly CadPathEdit[];
  remainingPaths: readonly CadHarvestedPath[];
  remainingPathIds: readonly string[];
  region: SceneRect;
  reference: ImageData;
  pageWidth: number;
  pageHeight: number;
  selected: readonly string[];
  mmPerPt?: number;
  onSelect: (id: string, add: boolean) => void;
  onMove: (delta: Point2D) => void;
  onDraw: (a: Point2D, b: Point2D) => void;
  onLocate?: (sourcePathId: string) => void;
  onApplyCalibration?: (mmPerPt: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const images = useRef(new Map<string, HTMLImageElement>());
  const [imageRevision, setImageRevision] = useState(0);

  const source = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = reference.width;
    c.height = reference.height;
    c.getContext('2d')?.putImageData(reference, 0, 0);
    return c;
  }, [reference]);

  const { paths, index } = useMemo(() => {
    const routePaths = routes.map(routeToNativePath);
    return { paths: routePaths, index: new NativePathScene(routePaths) };
  }, [routes]);

  const authored = useMemo(
    () =>
      nativeEdits.flatMap((e) => {
        if (!e.native || e.hidden) return [];
        try {
          let p = materializeNativePath(e.pathId, e.native);
          if (e.transform) p = transformNativePath(p, e.transform);
          if (e.x || e.y) p = transformNativePath(p, [1, 0, 0, 1, e.x, e.y]);
          return [p];
        } catch {
          return [];
        }
      }),
    [nativeEdits],
  );
  const authoredIndex = useMemo(() => new NativePathScene(authored), [authored]);

  useEffect(
    () => syncContentImages(images.current, authored.map((p) => p.content), () => setImageRevision((n) => n + 1)),
    [authored],
  );

  const originals = useMemo(() => {
    const ids = new Set(remainingPathIds);
    return remainingPaths
      .filter((p) => ids.has(p.id) && p.paintingOp !== 'clip-only')
      .flatMap((p) => {
        const bounds = pathGeometryBounds(p);
        return bounds ? [{ ...p, bounds: expandBounds(bounds, Math.max(0.5, p.strokeWidth)) }] : [];
      });
  }, [remainingPaths, remainingPathIds]);
  const originalIndex = useMemo(() => new NativePathScene(originals), [originals]);
  const remainingById = useMemo(() => new Map(remainingPaths.map((p) => [p.id, p])), [remainingPaths]);

  const extent = useMemo(() => extentForPaths(region, [...paths, ...authored]), [region, paths, authored]);
  const cache = useMemo(() => new WeightedCache<ReturnType<typeof routeToNativePath>, CachedPath>(10000, 200000), []);

  const [showRemaining, setShowRemaining] = useState(true);
  const [size, setSize] = useState({ w: 640, h: 460 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [display, setDisplay] = useState<'overlay' | 'source' | 'paths'>('overlay');
  const [tool, setTool] = useState<'select' | 'move' | 'pan' | 'line' | 'measure' | 'calibrate'>('select');
  const [snap, setSnap] = useState(true);
  const [showGrid, setShowGrid] = useState(false);
  const [gridSnap, setGridSnap] = useState(false);
  const [draft, setDraft] = useState<Point2D>();
  const [measurePts, setMeasurePts] = useState<Point2D[]>([]);
  const [calPts, setCalPts] = useState<Point2D[]>([]);
  const [calKnownMm, setCalKnownMm] = useState('1000');
  const drag = useRef<{ x: number; y: number; pan: Point2D } | null>(null);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const update = () => setSize({ w: Math.max(1, el.clientWidth), h: Math.max(1, el.clientHeight) });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitScale = Math.max(0.0001, Math.min(size.w / extent.width, size.h / extent.height));
  const scale = fitScale * zoom;
  const origin = {
    x: (size.w - extent.width * scale) / 2 + pan.x - extent.x * scale,
    y: (size.h - extent.height * scale) / 2 + pan.y - extent.y * scale,
  };
  const getPath = (p: ReturnType<typeof routeToNativePath>) => cachedPath(cache, p, 0, 0);
  const gridStepPt = mmPerPt && mmPerPt > 0 ? 5 / mmPerPt : DEFAULT_GRID_STEP_PT;

  const selectedBounds = useMemo(() => {
    if (!selected.length) return undefined;
    const chosen = new Set(selected);
    return mergeBounds([
      ...paths.filter((p) => chosen.has(p.id)).map((p) => p.bounds),
      ...authored.filter((p) => chosen.has(p.id)).map((p) => p.bounds),
      ...originals.filter((p) => chosen.has(p.id)).map((p) => p.bounds),
    ]);
  }, [selected, paths, authored, originals]);

  const locateTargetId = useMemo(() => {
    for (const id of selected) {
      if (remainingById.has(id)) return id;
      const route = routes.find((r) => r.id === id);
      if (route) {
        const direct = route.sourceIds.find((sid) => remainingById.has(sid));
        if (direct) return direct;
        const interval = route.sourceIntervals?.find((si) => remainingById.has(si.pathId))?.pathId;
        if (interval) return interval;
      }
    }
    return undefined;
  }, [selected, remainingById, routes]);

  function fitBox(box: SceneRect) {
    const pad = 16;
    const availW = Math.max(40, size.w - pad * 2);
    const availH = Math.max(40, size.h - pad * 2);
    const nextScale = Math.max(fitScale * 0.25, Math.min(fitScale * 20, Math.min(availW / Math.max(1e-3, box.width), availH / Math.max(1e-3, box.height))));
    const nextZoom = nextScale / fitScale;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const baseLeft = (size.w - extent.width * nextScale) / 2 - extent.x * nextScale;
    const baseTop = (size.h - extent.height * nextScale) / 2 - extent.y * nextScale;
    setZoom(nextZoom);
    setPan({
      x: size.w / 2 - (baseLeft + cx * nextScale),
      y: size.h / 2 - (baseTop + cy * nextScale),
    });
  }

  useLayoutEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    const dpr = prepareSurface(c, ctx, size.w, size.h);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size.w, size.h);
    ctx.translate(origin.x, origin.y);
    ctx.scale(scale, scale);

    if (display !== 'paths') {
      ctx.save();
      ctx.beginPath();
      ctx.rect(region.x, region.y, region.width, region.height);
      ctx.clip();
      ctx.globalAlpha = display === 'overlay' ? 0.55 : 1;
      ctx.drawImage(source, 0, 0, pageWidth, pageHeight);
      ctx.restore();
    }

    const visible = { x: -origin.x / scale, y: -origin.y / scale, width: size.w / scale, height: size.h / scale };

    if (display !== 'source' && showGrid && gridStepPt > 0) {
      const step = gridStepPt * Math.max(1, Math.ceil(6 / (gridStepPt * scale)));
      ctx.save();
      ctx.beginPath();
      ctx.rect(region.x, region.y, region.width, region.height);
      ctx.clip();
      ctx.strokeStyle = '#dbe4ed';
      ctx.lineWidth = 0.7 / scale;
      ctx.beginPath();
      for (let x = region.x; x <= region.x + region.width; x += step) {
        if (x >= visible.x - step && x <= visible.x + visible.width + step) {
          ctx.moveTo(x, region.y);
          ctx.lineTo(x, region.y + region.height);
        }
      }
      for (let y = region.y; y <= region.y + region.height; y += step) {
        if (y >= visible.y - step && y <= visible.y + visible.height + step) {
          ctx.moveTo(region.x, y);
          ctx.lineTo(region.x + region.width, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    if (display !== 'source') {
      const chosen = new Set(selected);
      if (showRemaining) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(region.x, region.y, region.width, region.height);
        ctx.clip();
        for (const e of originalIndex.query(visible, noPlacements)) {
          drawSourcePath(ctx, getPath(e.shape), e.shape, {
            scale,
            selected: chosen.has(e.shape.id),
            selectedColor: '#be123c',
            selectedWidthPx: 2.5,
            defaultStrokeColor: '#64748b',
            defaultFillColor: '#94a3b8',
            alphaScale: 0.65,
            minStrokePx: 0.5,
            images: images.current,
          });
        }
        ctx.restore();
      }
      for (const e of authoredIndex.query(visible, noPlacements)) {
        drawSourcePath(ctx, getPath(e.shape), e.shape, {
          scale,
          selected: chosen.has(e.shape.id),
          selectedColor: '#dc2626',
          selectedWidthPx: 3,
          defaultStrokeColor: '#475569',
          defaultFillColor: '#94a3b8',
          minStrokePx: 0.5,
          images: images.current,
        });
      }
      for (const e of index.query(visible, noPlacements)) {
        drawSourcePath(ctx, getPath(e.shape), e.shape, {
          scale,
          selected: chosen.has(e.shape.id),
          selectedColor: '#dc2626',
          selectedWidthPx: 3,
          overrideColor: '#0369a1',
          minStrokePx: 1.5,
          images: images.current,
        });
      }
    }

    if (draft && display !== 'source') {
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.arc(draft.x, draft.y, 4 / scale, 0, Math.PI * 2);
      ctx.fill();
    }
    if (measurePts.length && display !== 'source') {
      ctx.save();
      ctx.strokeStyle = '#047857';
      ctx.fillStyle = '#047857';
      ctx.lineWidth = 1.5 / scale;
      for (const p of measurePts) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.5 / scale, 0, Math.PI * 2);
        ctx.fill();
      }
      if (measurePts.length === 2) {
        ctx.beginPath();
        ctx.moveTo(measurePts[0].x, measurePts[0].y);
        ctx.lineTo(measurePts[1].x, measurePts[1].y);
        ctx.stroke();
      }
      ctx.restore();
    }
    if (calPts.length && display !== 'source') {
      ctx.save();
      ctx.strokeStyle = '#7c3aed';
      ctx.fillStyle = '#7c3aed';
      ctx.lineWidth = 1.5 / scale;
      for (const p of calPts) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.5 / scale, 0, Math.PI * 2);
        ctx.fill();
      }
      if (calPts.length === 2) {
        ctx.beginPath();
        ctx.moveTo(calPts[0].x, calPts[0].y);
        ctx.lineTo(calPts[1].x, calPts[1].y);
        ctx.stroke();
      }
      ctx.restore();
    }
  });

  function snapAt(target: Point2D, exclude: ReadonlySet<string> = new Set(), start?: Point2D) {
    const gridFallback = () => (showGrid && gridSnap ? snapToGrid(target, gridStepPt, region) : target);
    if (!snap) return gridFallback();
    const tol = 8 / scale;
    const box = { x: target.x - tol, y: target.y - tol, width: 2 * tol, height: 2 * tol };
    const candidates = [
      ...index.query(box, noPlacements),
      ...authoredIndex.query(box, noPlacements),
      ...(showRemaining ? originalIndex.query(box, noPlacements) : []),
    ].filter((e) => !exclude.has(e.shape.id));
    return snapPathPoint(target, tol, candidates, (entity, point) => !entity.shape.content ? insidePlan(point, region) : true, start)?.point ?? gridFallback();
  }

  function down(e: PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, pan };
  }

  function move(e: PointerEvent<HTMLCanvasElement>) {
    if (drag.current && tool === 'pan') {
      setPan({ x: drag.current.pan.x + e.clientX - drag.current.x, y: drag.current.pan.y + e.clientY - drag.current.y });
    }
  }

  function up(e: PointerEvent<HTMLCanvasElement>) {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (tool === 'pan' || display === 'source') return;
    if (tool === 'move') {
      let delta = { x: (e.clientX - d.x) / scale, y: (e.clientY - d.y) / scale };
      const chosenSet = new Set(selected);
      const firstRoute = routes.find((r) => chosenSet.has(r.id));
      const firstAuthored = !firstRoute ? authored.find((p) => chosenSet.has(p.id)) : undefined;
      if (firstRoute) {
        const a = pointAt(firstRoute.curve, 0);
        const target = snapAt({ x: a.x + delta.x, y: a.y + delta.y }, chosenSet, a);
        delta = { x: target.x - a.x, y: target.y - a.y };
      } else if (firstAuthored) {
        const anchor = { x: firstAuthored.bounds.x, y: firstAuthored.bounds.y };
        const target = snapAt({ x: anchor.x + delta.x, y: anchor.y + delta.y }, chosenSet, anchor);
        delta = { x: target.x - anchor.x, y: target.y - anchor.y };
      }
      onMove(delta);
      return;
    }
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left - origin.x) / scale;
    const y = (e.clientY - box.top - origin.y) / scale;
    const tol = 6 / scale;
    if (tool === 'line') {
      const p = snapAt({ x, y }, new Set(), draft);
      if (draft) {
        if (Math.hypot(p.x - draft.x, p.y - draft.y) > 1e-8) onDraw(draft, p);
        setDraft(undefined);
      } else {
        setDraft(p);
      }
      return;
    }
    if (tool === 'measure') {
      const p = snapAt({ x, y });
      setMeasurePts((old) => (old.length >= 2 ? [p] : [...old, p]));
      return;
    }
    if (tool === 'calibrate') {
      const p = snapAt({ x, y });
      setCalPts((old) => (old.length >= 2 ? [p] : [...old, p]));
      return;
    }
    const ctx = e.currentTarget.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.resetTransform();
    const pickBox = { x: x - tol, y: y - tol, width: 2 * tol, height: 2 * tol };
    const primary = [...authoredIndex.query(pickBox, noPlacements), ...index.query(pickBox, noPlacements)]
      .reverse()
      .find((p) => hitTestSourcePath(ctx, getPath(p.shape), p.shape, x, y, scale, 6));
    const fallback =
      !primary && showRemaining
        ? originalIndex
            .query(pickBox, noPlacements)
            .reverse()
            .find((p) => hitTestSourcePath(ctx, getPath(p.shape), p.shape, x, y, scale, 6))
        : undefined;
    ctx.restore();
    onSelect((primary ?? fallback)?.shape.id ?? '', e.shiftKey || e.ctrlKey || e.metaKey);
  }

  const measureDistPt = measurePts.length === 2 ? Math.hypot(measurePts[1].x - measurePts[0].x, measurePts[1].y - measurePts[0].y) : undefined;
  const calDistPt = calPts.length === 2 ? Math.hypot(calPts[1].x - calPts[0].x, calPts[1].y - calPts[0].y) : undefined;
  void imageRevision;

  return (
    <div
      className="flex min-w-0 flex-1 flex-col gap-1"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        if (draft || measurePts.length || calPts.length || tool !== 'select') {
          setDraft(undefined);
          setMeasurePts([]);
          setCalPts([]);
          setTool('select');
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-1 text-xs">
        {(['overlay', 'source', 'paths'] as const).map((v) => (
          <button key={v} type="button" className="rounded border px-2 py-1 aria-pressed:bg-sky-100 aria-pressed:text-slate-900" aria-pressed={display === v} onClick={() => setDisplay(v)}>
            {v}
          </button>
        ))}
        <label className="inline-flex items-center gap-1">
          <input type="checkbox" checked={showRemaining} onChange={(e) => setShowRemaining(e.target.checked)} /> Other source paths
        </label>
        {([
          ['select', 'select'],
          ['move', 'move'],
          ['pan', 'pan'],
          ['line', 'line'],
          ['measure', 'Measure distance'],
          ...(onApplyCalibration ? [['calibrate', 'Pick calibration'] as const] : []),
        ] as const).map(([v, label]) => (
          <button
            key={v}
            type="button"
            className="rounded border px-2 py-1 aria-pressed:bg-sky-100 aria-pressed:text-slate-900"
            aria-pressed={tool === v}
            onClick={() => {
              setTool(v);
              setDraft(undefined);
              if (v !== 'measure') setMeasurePts([]);
              if (v !== 'calibrate') setCalPts([]);
            }}
          >
            {label}
          </button>
        ))}
        <label className="inline-flex items-center gap-1">
          <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} /> Object snap
        </label>
        <label className="inline-flex items-center gap-1">
          <input type="checkbox" checked={showGrid} onChange={(e) => { setShowGrid(e.target.checked); if (!e.target.checked) setGridSnap(false); }} /> 5 mm grid
        </label>
        <label className="inline-flex items-center gap-1">
          <input type="checkbox" checked={showGrid && gridSnap} disabled={!showGrid} onChange={(e) => setGridSnap(e.target.checked)} /> Grid snap
        </label>
        <button type="button" className="rounded border px-2 py-1" onClick={() => setZoom((z) => Math.max(0.25, z / 1.25))}>−</button>
        <button type="button" className="rounded border px-2 py-1" onClick={() => setZoom((z) => Math.min(20, z * 1.25))}>+</button>
        <button type="button" className="rounded border px-2 py-1" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}>Fit</button>
        <button type="button" className="rounded border px-2 py-1 disabled:opacity-40" disabled={!selectedBounds} onClick={() => { if (selectedBounds) fitBox(selectedBounds); }}>Fit Selection</button>
        {onLocate && (
          <button type="button" className="rounded border px-2 py-1 disabled:opacity-40" disabled={!locateTargetId} onClick={() => { if (locateTargetId) onLocate(locateTargetId); }}>
            Locate on PDF
          </button>
        )}
      </div>
      {(tool === 'measure' || measureDistPt !== undefined) && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-xs">
          <span>{measurePts.length < 2 ? `Pick 2 points to measure (${measurePts.length}/2).` : `Sheet: ${measureDistPt!.toFixed(2)} pt`}</span>
          {measureDistPt !== undefined && mmPerPt && mmPerPt > 0 && (
            <span data-testid="v3-measured-distance">Real: {(measureDistPt * mmPerPt).toFixed(2)} mm</span>
          )}
        </div>
      )}
      {(tool === 'calibrate' || calDistPt !== undefined) && onApplyCalibration && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-xs">
          <span>{calPts.length < 2 ? `Pick 2 calibration points (${calPts.length}/2).` : `Span: ${calDistPt!.toFixed(2)} pt`}</span>
          {calDistPt !== undefined && calDistPt > 1e-6 && (
            <>
              <label>
                Known mm <input className="w-20 rounded border px-1 py-0.5 dark:bg-slate-900" type="number" min="0.001" step="any" value={calKnownMm} onChange={(e) => setCalKnownMm(e.target.value)} />
              </label>
              <button
                type="button"
                className="rounded border px-2 py-0.5"
                onClick={() => {
                  const mm = Number(calKnownMm);
                  if (Number.isFinite(mm) && mm > 0) {
                    onApplyCalibration(mm / calDistPt);
                    setCalPts([]);
                    setTool('select');
                  }
                }}
              >
                Apply calibration
              </button>
            </>
          )}
        </div>
      )}
      <div ref={host} className="relative min-h-[420px] flex-1 overflow-hidden border bg-white">
        <canvas
          ref={canvas}
          tabIndex={0}
          className="absolute inset-0 h-full w-full focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-600"
          style={{ touchAction: 'none', cursor: tool === 'pan' ? 'grab' : display === 'source' ? 'default' : 'crosshair' }}
          aria-label="Engineering V3 drawing"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={() => {
            drag.current = null;
          }}
        />
      </div>
    </div>
  );
}
