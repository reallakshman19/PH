import { readFillColor, readStrokeColor, readStrokeWidth, readAppearanceOpacity } from '../../core/annotations/readers';
import React from 'react';
import type { AnnotationNodeProps, CalloutLeaderBranch, Point2D } from '../../core/annotations/types';
import { calloutAttachmentForBody, computeMultiCalloutPaths, computeCadCalloutGeometry, primaryCalloutLeader } from '../../core/annotations/callout-geometry';
import { SelectionHandles } from './shared/SelectionHandles';
import { FreeTextPreview } from './shared/FreeTextPreview';
import { InlineTextEditor } from './shared/InlineTextEditor';
import { CalloutTextSpans } from './shared/CalloutTextInput';
import { normalizeCalloutTextRuns } from '../../core/annotations/calloutTextRuns';

interface CalloutExtras {
  anchorPoint?: Point2D | null;
  kneePoint?: Point2D | null;
  onAnchorDragStart?: (e: React.PointerEvent<SVGElement>) => void;
  onKneeDragStart?: (e: React.PointerEvent<SVGElement>, knee: Point2D) => void;
  onLeaderAnchorDragStart?: (leaderId: string, e: React.PointerEvent<SVGElement>) => void;
  onLeaderKneeDragStart?: (leaderId: string, e: React.PointerEvent<SVGElement>) => void;
}

export const CalloutNode: React.FC<AnnotationNodeProps<'callout'> & CalloutExtras> = ({
  previewOnly,
  annotation,
  rect,
  scale,
  isSelected,
  isEditing,
  editingValue,
  onSelect,
  onTransformStart,
  onDoubleClick,
  onCommitEdit,
  anchorPoint,
  kneePoint,
  onAnchorDragStart,
  onKneeDragStart,
  onLeaderAnchorDragStart,
  onLeaderKneeDragStart,
  pageRotation = 0,
}) => {
  const protectedTypography = Boolean(annotation.data.nativeInterop?.richText || annotation.data.nativeAppearanceImported
    || (annotation.data.nativeSourceRef && !annotation.data.nativeAppearanceRef));
  const calloutRuns = protectedTypography ? undefined
    : normalizeCalloutTextRuns(annotation.data.calloutTextRuns, annotation.data.text ?? '');
  const borderColor = readStrokeColor(annotation);
  const isTransparentBg = annotation.data?.backgroundColor === 'transparent';
  const fillColor = isTransparentBg ? 'transparent' : readFillColor(annotation);
  const borderWidth = readStrokeWidth(annotation);
  const primary = primaryCalloutLeader(annotation.data);
  const effectiveAnchor = anchorPoint !== undefined ? anchorPoint : primary?.anchor;
  const effectiveKnee = kneePoint !== undefined ? kneePoint : primary?.knee;
  const leaderStyle = effectiveKnee ? 'elbow' : primary?.leaderStyle;
  const arrowHead = primary?.arrowHead ?? 'open';
  const sourcePageRotation = annotation.data.nativeCopySource
    ? (annotation.data.nativeAppearancePageRotation ?? pageRotation) : pageRotation;
  // The body rectangle is already in displayed page coordinates. Foreign
  // FreeText /Rotate counter-rotates its glyphs relative to the PDF page.
  const contentRotation = sourcePageRotation
    - (annotation.data.nativeAppearanceRotation ?? 0)
    + (annotation.data.nativeOrientationAdjustment ?? 0);
  const sideways = ((contentRotation % 180) + 180) % 180 === 90;
  const bodyWidth = sideways ? rect.height : rect.width;
  const bodyHeight = sideways ? rect.width : rect.height;

  const visualBox = {
    x: rect.x + (rect.width - bodyWidth) / 2,
    y: rect.y + (rect.height - bodyHeight) / 2,
    width: bodyWidth,
    height: bodyHeight,
  };

  const rawLeaders: CalloutLeaderBranch[] = effectiveAnchor ? [
    { id: primary?.id ?? 'primary', anchor: effectiveAnchor, knee: effectiveKnee, leaderStyle, arrowHead },
    ...(annotation.data.leaders?.slice(1) ?? []),
  ] : [];

  const scaledLeaders = rawLeaders.map((branch) => ({
    ...branch,
    anchor: { x: branch.anchor.x * scale, y: branch.anchor.y * scale },
    knee: branch.knee ? { x: branch.knee.x * scale, y: branch.knee.y * scale } : null,
  }));

  const shelfStyle = annotation.data?.shelfStyle ?? 'none';
  const shelfLength = typeof annotation.data?.shelfLength === 'number'
    ? annotation.data.shelfLength * scale
    : (shelfStyle !== 'none' ? 16 * scale : 0);

  const cadGeom = shelfStyle !== 'none'
    ? computeCadCalloutGeometry(visualBox, scaledLeaders, {
        shelfStyle,
        shelfLength,
        arrowHead,
        leaderStyle,
      })
    : null;

  const attachment = calloutAttachmentForBody(annotation.data, annotation.rect);
  const paths = cadGeom ? cadGeom.leaders : computeMultiCalloutPaths(
    scaledLeaders, visualBox, attachment && { x: attachment.x * scale, y: attachment.y * scale },
  );
  const strokeWidth = Math.max(borderWidth * scale, 1);

  return (
    <div
      data-annotation-container={previewOnly ? undefined : 'callout'}
      data-native-annotation-id={previewOnly ? undefined : annotation.data.nativeSourceRef ? annotation.id : undefined}
      data-native-source-ref={previewOnly ? undefined : annotation.data.nativeSourceRef}
      data-native-selected={previewOnly ? undefined : isSelected ? 'true' : 'false'}
      className="absolute inset-0 w-full h-full pointer-events-none"
      style={{ opacity: readAppearanceOpacity(annotation) }}
    >
      {paths.length > 0 && (
        <svg
          className="absolute inset-0 w-full h-full pointer-events-none"
          width="100%"
          height="100%"
          style={{
            overflow: 'visible',
            zIndex: isSelected && !isEditing ? 1 : undefined,
            transform: annotation.data.rotation ? `rotate(${annotation.data.rotation}deg)` : undefined,
            transformOrigin: `${rect.x + rect.width / 2}px ${rect.y + rect.height / 2}px`,
          }}
        >
          {cadGeom && cadGeom.shelf.length > 0 && (
            <line
              data-testid={previewOnly ? undefined : 'callout-landing-shelf'}
              x1={cadGeom.shelf.start.x}
              y1={cadGeom.shelf.start.y}
              x2={cadGeom.shelf.end.x}
              y2={cadGeom.shelf.end.y}
              stroke={borderColor}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              style={{ pointerEvents: 'none' }}
            />
          )}
          {paths.map((p, index) => {
            const canDragAnchor = Boolean(onLeaderAnchorDragStart || (index === 0 && onAnchorDragStart));
            const canDragKnee = Boolean(onLeaderKneeDragStart || (index === 0 && onKneeDragStart));
            const kneeHandle = p.kneePoint ?? (isSelected && index === 0 && p.points.length >= 2 ? {
              x: (p.points[p.points.length - 2].x + p.anchorPoint.x) / 2,
              y: (p.points[p.points.length - 2].y + p.anchorPoint.y) / 2,
            } : null);
            return (
              <React.Fragment key={p.id}>
                {/* Wide transparent hit target for leader line click & drag */}
                <polyline
                  points={p.points.map((point) => `${point.x},${point.y}`).join(' ')}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={Math.max(strokeWidth, 14)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ pointerEvents: 'stroke', cursor: isSelected ? 'move' : 'pointer', touchAction: 'none' }}
                  onPointerDown={(e) => {
                    onSelect(e as unknown as React.PointerEvent<HTMLDivElement>);
                    onTransformStart(e as unknown as React.PointerEvent<HTMLDivElement>, 'move-all');
                  }}
                />
                {/* Visible leader line */}
                <polyline
                  points={p.points.map((point) => `${point.x},${point.y}`).join(' ')}
                  fill="none"
                  stroke={borderColor}
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ pointerEvents: 'none' }}
                />
                {p.arrowHead !== 'none' && p.points.length >= 2 && (
                  <LeaderArrowHead
                    from={p.points[p.points.length - 2]}
                    to={p.anchorPoint}
                    color={borderColor}
                    strokeWidth={strokeWidth}
                    styleType={p.arrowHead}
                    scale={scale}
                    cursor={canDragAnchor ? 'crosshair' : (isSelected ? 'move' : 'pointer')}
                    onPointerDown={(e) => {
                      if (onLeaderAnchorDragStart) {
                        onLeaderAnchorDragStart(p.id, e);
                      } else if (index === 0 && onAnchorDragStart) {
                        onAnchorDragStart(e);
                      } else {
                        onSelect(e as unknown as React.PointerEvent<HTMLDivElement>);
                        onTransformStart(e as unknown as React.PointerEvent<HTMLDivElement>, 'move-all');
                      }
                    }}
                  />
                )}
                {canDragAnchor && (
                  <circle
                    cx={p.anchorPoint.x}
                    cy={p.anchorPoint.y}
                    r={Math.max(5 * scale, 3)}
                    fill={borderColor}
                    cursor="crosshair"
                    data-testid={previewOnly ? undefined : 'callout-anchor-handle'}
                    data-leader-id={p.id}
                    style={{ pointerEvents: 'all', touchAction: 'none' }}
                    onPointerDown={(e) => {
                      if (onLeaderAnchorDragStart) {
                        onLeaderAnchorDragStart(p.id, e);
                      } else if (onAnchorDragStart) {
                        onAnchorDragStart(e);
                      }
                    }}
                  />
                )}
                {canDragKnee && kneeHandle && (
                  <circle
                    cx={kneeHandle.x}
                    cy={kneeHandle.y}
                    r={Math.max(5 * scale, 3)}
                    fill="#3b82f6"
                    stroke="#ffffff"
                    strokeWidth={Math.max(1.5 * scale, 1)}
                    cursor="move"
                    data-testid={previewOnly ? undefined : 'callout-knee-handle'}
                    data-leader-id={p.id}
                    style={{ pointerEvents: 'all', touchAction: 'none' }}
                    onPointerDown={(e) => {
                      if (onLeaderKneeDragStart) {
                        onLeaderKneeDragStart(p.id, e);
                      } else if (onKneeDragStart) {
                        onKneeDragStart(e, { x: kneeHandle.x / scale, y: kneeHandle.y / scale });
                      }
                    }}
                  />
                )}
              </React.Fragment>
            );
          })}
        </svg>
      )}
      <div
        style={{
          position: 'absolute',
          left: visualBox.x,
          top: visualBox.y,
          width: visualBox.width,
          height: isEditing ? 'auto' : visualBox.height,
          minHeight: isEditing ? visualBox.height : undefined,
          background: isEditing
            ? (isTransparentBg ? 'transparent' : readFillColor(annotation))
            : fillColor,
          border: isEditing ? 'none' : `${borderWidth}px solid ${borderColor}`,
          borderRadius: 4,
          padding: '1px 3px',
          color: annotation.data?.textColor ?? '#111827',
          fontFamily: annotation.data?.fontFamily ?? 'Helvetica, Arial, sans-serif',
          fontSize: (annotation.data?.fontSize ?? 10) * scale,
          fontWeight: annotation.data?.fontWeight ?? 'normal',
          fontStyle: annotation.data?.fontStyle ?? 'normal',
          textAlign: annotation.data?.textAlign ?? 'left',
          cursor: isEditing ? 'text' : (isSelected ? 'move' : 'pointer'),
          pointerEvents: 'all',
          outline: (isSelected && !isEditing) ? `2px solid ${borderColor}` : 'none',
          overflow: isEditing ? 'visible' : 'hidden',
          zIndex: isEditing ? 50 : undefined,
          boxSizing: 'border-box',
          touchAction: 'none',
          userSelect: 'none',
          transform: `rotate(${contentRotation + (annotation.data.rotation ?? 0)}deg)`,
        }}
        data-annotation-type={previewOnly ? undefined : 'callout'}
        data-native-annotation-hit-target={previewOnly ? undefined : annotation.data.nativeSourceRef ? '' : undefined}
        onPointerDown={(e) => {
          onSelect(e);
          onTransformStart(e, 'move');
        }}
        onDoubleClick={onDoubleClick}
      >
        {isEditing ? (
          <InlineTextEditor
            defaultValue={editingValue ?? ''}
            typography={protectedTypography ? 'protected' : 'standard'}
            calloutRuns={protectedTypography ? undefined : calloutRuns ?? []}
            style={{
              fontSize: annotation.data?.fontSize ?? 10,
              fontFamily: annotation.data?.fontFamily ?? 'Helvetica, Arial, sans-serif',
              fontWeight: annotation.data?.fontWeight ?? 'normal',
              fontStyle: annotation.data?.fontStyle ?? 'normal',
              textAlign: annotation.data?.textAlign ?? 'left',
              color: annotation.data?.textColor ?? '#111827',
              backgroundColor: isTransparentBg ? 'transparent' : readFillColor(annotation),
            }}
            bounds={{ width: visualBox.width, height: visualBox.height, y: visualBox.y }}
            scale={scale}
            onCommit={(val, stylePatch) => (stylePatch !== undefined ? onCommitEdit?.(val, stylePatch) : onCommitEdit?.(val))}
            onCancel={() => onCommitEdit?.(editingValue ?? '')}
          />
        ) : (
          <FreeTextPreview
            className="select-none"
            text={annotation.data?.text ?? ''}
            styleKey={`${bodyWidth}/${bodyHeight}/${scale}/${annotation.data?.fontSize}/${annotation.data?.fontWeight}/${annotation.data?.fontStyle}`}
          >
            {calloutRuns && <CalloutTextSpans runs={calloutRuns} scale={scale} />}
          </FreeTextPreview>
        )}
        {isSelected && !isEditing && !annotation.data.nativeCalloutResizeReadOnly && (
          <SelectionHandles rect={visualBox} onTransformStart={onTransformStart} />
        )}
      </div>
    </div>
  );
};

interface LeaderArrowHeadProps {
  from: Point2D;
  to: Point2D;
  color: string;
  strokeWidth: number;
  styleType: 'open' | 'filled' | 'circle' | 'square' | 'slash' | 'diamond';
  scale?: number;
  cursor?: string;
  onPointerDown?: (e: React.PointerEvent<SVGElement>) => void;
}

const LeaderArrowHead: React.FC<LeaderArrowHeadProps> = ({
  from,
  to,
  color,
  strokeWidth,
  styleType,
  scale = 1,
  cursor = 'pointer',
  onPointerDown,
}) => {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const length = Math.max(10 * scale, strokeWidth * 4);
  const left = {
    x: to.x - length * Math.cos(angle - Math.PI / 7),
    y: to.y - length * Math.sin(angle - Math.PI / 7),
  };
  const right = {
    x: to.x - length * Math.cos(angle + Math.PI / 7),
    y: to.y - length * Math.sin(angle + Math.PI / 7),
  };

  const style: React.CSSProperties = {
    pointerEvents: onPointerDown ? 'all' : 'none',
    cursor,
    touchAction: 'none',
  };

  if (styleType === 'filled') {
    return (
      <polygon
        points={`${to.x},${to.y} ${left.x},${left.y} ${right.x},${right.y}`}
        fill={color}
        style={style}
        onPointerDown={onPointerDown}
      />
    );
  }

  if (styleType === 'circle') {
    const r = Math.max(4 * scale, strokeWidth * 2);
    return (
      <circle
        cx={to.x}
        cy={to.y}
        r={r}
        fill={color}
        style={style}
        onPointerDown={onPointerDown}
      />
    );
  }

  if (styleType === 'square') {
    const s = Math.max(4 * scale, strokeWidth * 2);
    return (
      <rect
        x={to.x - s}
        y={to.y - s}
        width={2 * s}
        height={2 * s}
        fill={color}
        style={style}
        onPointerDown={onPointerDown}
      />
    );
  }

  if (styleType === 'slash') {
    const s = Math.max(6 * scale, strokeWidth * 2.5);
    return (
      <line
        x1={to.x - s}
        y1={to.y - s}
        x2={to.x + s}
        y2={to.y + s}
        stroke={color}
        strokeWidth={strokeWidth * 1.5}
        strokeLinecap="round"
        style={style}
        onPointerDown={onPointerDown}
      />
    );
  }

  if (styleType === 'diamond') {
    const s = Math.max(5 * scale, strokeWidth * 2);
    return (
      <polygon
        points={`${to.x},${to.y - s} ${to.x + s},${to.y} ${to.x},${to.y + s} ${to.x - s},${to.y}`}
        fill={color}
        style={style}
        onPointerDown={onPointerDown}
      />
    );
  }

  return (
    <g style={style} onPointerDown={onPointerDown}>
      <line x1={to.x} y1={to.y} x2={left.x} y2={left.y} stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <line x1={to.x} y1={to.y} x2={right.x} y2={right.y} stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </g>
  );
};
