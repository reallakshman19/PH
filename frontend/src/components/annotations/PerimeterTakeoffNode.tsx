import React, { useMemo } from 'react';
import type { AnnotationNodeProps, Point2D } from '../../core/annotations/types';
import {
  getAnnotationLocalPoints,
  getAnnotationPageVertices,
} from '../../core/annotations/pointsSpace';
import { useAnnotationStore } from '../../core/annotations/store';
import { usePipingTableStore } from '../../core/pipeline-geometry/table-store/pipingTableStore';
import { isPipeEligibleAnnotation } from '../../core/pipeline-geometry/pipelineCoordinateExport';
import { SelectionHandles } from './shared/SelectionHandles';
import {
  computeRealWorldDistance,
  formatDimensionLabel,
  resolveEffectiveCalibration,
  type ScaleCalibration,
} from '../../core/annotations/calibration';

const EMPTY_ANNOTATIONS: ReturnType<typeof useAnnotationStore.getState>['annotations'] = [];
const EMPTY_ROWS: ReturnType<typeof usePipingTableStore.getState>['coordinateRows'] = [];

export const PerimeterTakeoffNode: React.FC<AnnotationNodeProps<'line' | 'perimeter-takeoff'>> = ({
  previewOnly,
  annotation,
  rect,
  scale,
  isSelected,
  showEngineeringLabels = true,
  onSelect,
  onTransformStart,
  onVertexDragStart,
  onInsertMidpointVertex,
  onDeleteVertex,
}) => {
  const strokeColor = (annotation.data?.borderColor as string) ?? '#2563eb'; // Engineering blue pipe line
  const strokeWidth = (typeof annotation.data?.borderWidth === 'number' ? annotation.data.borderWidth : 2) * scale;
  const startNode = typeof annotation.data?.startNodeNumber === 'number' ? annotation.data.startNodeNumber : 100;
  const nodeInc = typeof annotation.data?.nodeIncrement === 'number' ? annotation.data.nodeIncrement : 10;
  const dashArray =
    annotation.data?.borderStyle === 'dashed'
      ? `${4 * scale} ${3 * scale}`
      : annotation.data?.borderStyle === 'dotted'
        ? `${scale} ${2 * scale}`
        : undefined;

  const annotations = useAnnotationStore((state) => showEngineeringLabels ? state.annotations : EMPTY_ANNOTATIONS);
  const pageCalibration = useAnnotationStore(
    (state) => showEngineeringLabels ? state.pageCalibrations[annotation.pageNumber] : undefined,
  );
  const coordinateRows = usePipingTableStore((state) => showEngineeringLabels ? state.coordinateRows : EMPTY_ROWS);

  const calibration: ScaleCalibration = useMemo(
    () => resolveEffectiveCalibration(pageCalibration, annotation.data),
    [pageCalibration, annotation.data],
  );

  // Resolve points relative to annotation.rect and project onto scaled canvas coordinates
  const points = useMemo(() => {
    const local = getAnnotationLocalPoints(annotation);
    const pts: Point2D[] = [];
    if (local.length >= 4) {
      for (let i = 0; i < local.length - 1; i += 2) {
        pts.push({
          x: rect.x + local[i] * scale,
          y: rect.y + local[i + 1] * scale,
        });
      }
    } else {
      pts.push({ x: rect.x, y: rect.y + rect.height / 2 });
      pts.push({ x: rect.x + rect.width, y: rect.y + rect.height / 2 });
    }
    return pts;
  }, [annotation, rect, scale]);

  const syncedAnnotationNodes = useMemo(() => {
    const matching = coordinateRows.filter((row) => row.annotationId === annotation.id);
    return matching.length === points.length ? matching : null;
  }, [coordinateRows, annotation.id, points.length]);

  const resolvedStartNode = useMemo(() => {
    if (typeof annotation.data?.startNodeNumber === 'number') {
      return annotation.data.startNodeNumber;
    }
    if (syncedAnnotationNodes) {
      return syncedAnnotationNodes[0]?.nodeNumber ?? startNode;
    }
    let current = 100;
    for (const candidate of annotations) {
      if (candidate.pageNumber !== annotation.pageNumber) continue;
      if (!isPipeEligibleAnnotation(candidate, false)) continue;
      const candStart =
        typeof candidate.data?.startNodeNumber === 'number' && Number.isFinite(candidate.data.startNodeNumber)
          ? Math.max(current, candidate.data.startNodeNumber)
          : current;
      if (candidate.id === annotation.id) return candStart;
      const candVerts = getAnnotationPageVertices(candidate);
      const vertCount = candVerts.length >= 2 ? candVerts.length : 2;
      const inc = typeof candidate.data?.nodeIncrement === 'number' ? candidate.data.nodeIncrement : 10;
      current = candStart + vertCount * inc;
    }
    return startNode;
  }, [annotation, annotations, syncedAnnotationNodes, startNode]);

  // Calculate segment lengths and cumulative total
  const segments = useMemo(() => {
    let totalRealWorld = 0;
    let total3DMm = 0;
    let hasVerticalDelta = false;
    const segs: Array<{
      p1: Point2D;
      p2: Point2D;
      midX: number;
      midY: number;
      label: string;
      lengthUnitValue: number;
    }> = [];

    for (let i = 0; i < points.length - 1; i++) {
      const p1 = points[i];
      const p2 = points[i + 1];
      const unscaledP1 = { x: p1.x / scale, y: p1.y / scale };
      const unscaledP2 = { x: p2.x / scale, y: p2.y / scale };

      let label = showEngineeringLabels ? formatDimensionLabel(unscaledP1, unscaledP2, calibration) : '';
      const lengthUnitValue = computeRealWorldDistance(unscaledP1, unscaledP2, calibration);
      totalRealWorld += lengthUnitValue;

      if (syncedAnnotationNodes && i + 1 < syncedAnnotationNodes.length) {
        const dz = syncedAnnotationNodes[i + 1].z - syncedAnnotationNodes[i].z;
        const seg3dMm = syncedAnnotationNodes[i].lengthToNextMm;
        if (Math.abs(dz) > 0.5) {
          hasVerticalDelta = true;
          label = `${label} (ΔZ ${dz > 0 ? '+' : ''}${Math.round(dz)}mm)`;
        }
        if (typeof seg3dMm === 'number') {
          total3DMm += seg3dMm;
        }
      }

      segs.push({
        p1,
        p2,
        midX: (p1.x + p2.x) / 2,
        midY: (p1.y + p2.y) / 2,
        label,
        lengthUnitValue,
      });
    }

    return { segs, totalRealWorld, total3DMm, hasVerticalDelta };
  }, [points, scale, calibration, syncedAnnotationNodes, showEngineeringLabels]);

  const polylinePoints = useMemo(() => {
    return points.map((p) => `${p.x},${p.y}`).join(' ');
  }, [points]);

  const formattedTotal = Number(segments.totalRealWorld.toFixed(calibration.precision)).toLocaleString();
  const totalLabel = segments.hasVerticalDelta
    ? `${formattedTotal} ${calibration.unit} (3D: ${Math.round(segments.total3DMm).toLocaleString()} mm, ${segments.segs.length} segs)`
    : `${formattedTotal} ${calibration.unit} (${segments.segs.length} segs)`;

  return (
    <div
      data-annotation-type={previewOnly ? undefined : 'perimeter-takeoff'}
      className="absolute inset-0 w-full h-full pointer-events-none"
      style={{ opacity: annotation.data?.opacity ?? 1 }}
    >
      <svg
        className="absolute inset-0 w-full h-full pointer-events-none"
        width="100%"
        height="100%"
        style={{ overflow: 'visible' }}
      >
        {/* Transparent wide hit polyline for selection */}
        <polyline
          points={polylinePoints}
          fill="none"
          stroke="transparent"
          strokeWidth={Math.max(16, strokeWidth * 4)}
          style={{ pointerEvents: 'stroke', cursor: isSelected ? 'move' : 'pointer' }}
          onPointerDown={(e) => {
            onSelect(e as unknown as React.PointerEvent<HTMLDivElement>);
            onTransformStart(e as unknown as React.PointerEvent<HTMLDivElement>, 'move');
          }}
        />

        {/* Visible centerline pipe run */}
        <polyline
          points={polylinePoints}
          fill="none"
          stroke={strokeColor}
          strokeWidth={strokeWidth}
          strokeDasharray={dashArray}
          strokeLinejoin="round"
          strokeLinecap="round"
          style={{ pointerEvents: 'none' }}
        />

        {/* Segment Dimension Badges & Selected Midpoint Insert Grips */}
        {(showEngineeringLabels || isSelected) && segments.segs.map((seg, idx) => {
          const midPagePt = { x: seg.midX / scale, y: seg.midY / scale };
          const badgeWidth = Math.max(64, seg.label.length * 6.5 + 14);
          return (
            <g key={`seg-${idx}`} transform={`translate(${seg.midX}, ${seg.midY})`}>
              {showEngineeringLabels && <g data-engineering-label="segment">
              <rect
                x={-badgeWidth / 2}
                y={-9}
                width={badgeWidth}
                height={18}
                rx={3}
                fill="#ffffff"
                stroke={strokeColor}
                strokeWidth={1}
                opacity={0.92}
              />
              <text
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={10}
                fontWeight="600"
                fill="#1e293b"
              >
                {seg.label}
              </text></g>}
              {isSelected && !annotation.data?.locked && onInsertMidpointVertex && (
                <circle
                  data-midpoint-handle={idx}
                  cy={-16 * scale}
                  r={4.5 * scale}
                  fill="#06b6d4"
                  stroke="#ffffff"
                  strokeWidth={1.25 * scale}
                  style={{ pointerEvents: 'all', cursor: 'copy' }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    onInsertMidpointVertex(idx, midPagePt);
                  }}
                >
                  <title>Insert bend vertex on segment</title>
                </circle>
              )}
            </g>
          );
        })}

        {/* Vertex Node Markers (CAESAR II Node Numbers + Interactive Vertex Grips) */}
        {(showEngineeringLabels || isSelected) && points.map((p, idx) => {
          const nodeNum = syncedAnnotationNodes?.[idx]?.nodeNumber ?? (resolvedStartNode + idx * nodeInc);
          const canEditVertices = isSelected && !annotation.data?.locked && Boolean(onVertexDragStart);
          return (
            <g key={`node-${idx}`} transform={`translate(${p.x}, ${p.y})`}>
              <circle
                data-vertex-handle={idx}
                r={(canEditVertices ? 7 : 6) * scale}
                fill={canEditVertices ? '#eff6ff' : '#ffffff'}
                stroke={strokeColor}
                strokeWidth={(canEditVertices ? 2 : 1.5) * scale}
                style={canEditVertices ? { pointerEvents: 'all', cursor: 'grab' } : undefined}
                onPointerDown={
                  canEditVertices
                    ? (e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        if (e.altKey && onDeleteVertex) {
                          onDeleteVertex(idx);
                          return;
                        }
                        onVertexDragStart?.(e, idx);
                      }
                    : undefined
                }
              >
                {canEditVertices && (
                  <title>Drag vertex to reshape (Alt+Click to remove)</title>
                )}
              </circle>
              {showEngineeringLabels && <text data-engineering-label="node"
                y={-10 * scale}
                textAnchor="middle"
                fontSize={9 * scale}
                fontWeight="700"
                fill="#2563eb"
                stroke="#ffffff"
                strokeWidth={0.5}
              >
                {nodeNum}
              </text>}
            </g>
          );
        })}

        {/* Total Run Summary Badge at last vertex */}
        {showEngineeringLabels && points.length > 0 && (
          <g data-engineering-label="total"
            transform={`translate(${points[points.length - 1].x + 12}, ${
              points[points.length - 1].y + 12
            })`}
          >
            <rect
              x={0}
              y={-11}
              width={totalLabel.length * 7 + 16}
              height={22}
              rx={4}
              fill="#1e293b"
              stroke="#38bdf8"
              strokeWidth={1}
            />
            <text
              x={8}
              y={0}
              dominantBaseline="central"
              fontSize={11}
              fontWeight="700"
              fill="#38bdf8"
            >
              {totalLabel}
            </text>
          </g>
        )}
      </svg>
      {isSelected && (
        <div
          style={{
            position: 'absolute',
            left: rect.x,
            top: rect.y,
            width: rect.width,
            height: rect.height,
            outline: '1px dashed rgba(37, 99, 235, 0.55)',
            pointerEvents: 'none',
          }}
        >
          <SelectionHandles rect={rect} onTransformStart={onTransformStart} />
        </div>
      )}
    </div>
  );
};
