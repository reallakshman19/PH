export type CloudArcStyle = 'convex' | 'concave';

export function isCloudArcStyle(value: unknown): value is CloudArcStyle {
  return value === 'convex' || value === 'concave';
}

type Point = readonly [x: number, y: number];
type Cubic = readonly [Point, Point, Point];

/** Screen-space cubics in PDF points; the same geometry drives every renderer.
 * Convex arcs stand outside the chord, not outside the annotation bounds.
 * Inset is derived from the controls and stroke so the native Form never clips
 * the sides. Short/thin rectangles retain an unambiguous, noncrossing path. */
export function cloudArcPath(
  width: number,
  height: number,
  style: CloudArcStyle,
  strokeWidth: number,
  arcRadius = 8,
): { start: Point; curves: Cubic[] } | undefined {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
  const smallest = Math.min(width, height);
  const radius = Number.isFinite(arcRadius) ? Math.min(48, Math.max(1, arcRadius)) : 8;
  const halfStroke = Number.isFinite(strokeWidth) ? Math.max(0, strokeWidth) / 2 : 0;
  const strokeInset = Math.min(halfStroke, smallest / 5);
  const outward = style === 'convex';
  const amplitudeLimit = Math.min(radius * 0.7, (smallest - 2 * strokeInset) / 4);
  const inset = strokeInset + (outward ? amplitudeLimit : 0);
  const corners: Point[] = [
    [inset, inset], [width - inset, inset],
    [width - inset, height - inset], [inset, height - inset],
  ];
  const curves: Cubic[] = [];
  const direction = outward ? -1 : 1;
  const preferredChord = Math.max(12, radius * 2);
  for (let side = 0; side < 4; side += 1) {
    const [x, y] = corners[side];
    const [endX, endY] = corners[(side + 1) % 4];
    const dx = endX - x;
    const dy = endY - y;
    const length = Math.hypot(dx, dy);
    const count = Math.min(512, Math.max(1, Math.round(length / preferredChord)));
    const amplitude = Math.min(amplitudeLimit, 0.28 * length / count);
    const offsetX = -dy / length * direction * amplitude;
    const offsetY = dx / length * direction * amplitude;
    for (let index = 0; index < count; index += 1) {
      const fromX = x + dx * index / count;
      const fromY = y + dy * index / count;
      const toX = x + dx * (index + 1) / count;
      const toY = y + dy * (index + 1) / count;
      curves.push([[fromX + offsetX, fromY + offsetY], [toX + offsetX, toY + offsetY], [toX, toY]]);
    }
  }
  return { start: corners[0], curves };
}

export function cloudArcSvgPath(
  width: number,
  height: number,
  style: CloudArcStyle,
  strokeWidth: number,
  arcRadius?: number,
): string {
  const path = cloudArcPath(width, height, style, strokeWidth, arcRadius);
  if (!path) return '';
  const point = ([x, y]: Point) => `${x.toFixed(4)} ${y.toFixed(4)}`;
  return `M ${point(path.start)} ${path.curves.map((curve) => `C ${curve.map(point).join(' ')}`).join(' ')} Z`;
}
