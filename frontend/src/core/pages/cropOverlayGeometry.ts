import type { PdfAnnotation, Point2D } from '@/core/annotations/types';
import { normalizeAnnotationGeometry } from '@/core/annotations/normalized';
import type { PageCropChange } from '@/core/pdf-mutation/pdfMarginCropping';
import type { WriterElementV2, WriterTableCellStyle } from '@/core/writer-v2/types';

/** Crop changes the viewport origin, not the underlying PDF coordinates. */
export function remapCropAnnotation(annotation: PdfAnnotation, change?: PageCropChange): PdfAnnotation {
  if (!change) return annotation;
  const { x, y } = change.shift;
  const s = change.contentScale ?? 1;
  const translate = (point: Point2D) => ({ x: point.x * s + x, y: point.y * s + y });
  const movePairs = (points: number[]) => points.map((coordinate, index) => coordinate * s + (index % 2 === 0 ? x : y));
  const rect = { ...translate(annotation.rect), width: annotation.rect.width * s, height: annotation.rect.height * s };
  const data = { ...annotation.data };
  if (data.p1) data.p1 = translate(data.p1);
  if (data.p2) data.p2 = translate(data.p2);
  if (data.anchor) data.anchor = translate(data.anchor);
  if (data.knee) data.knee = translate(data.knee);
  if (data.leaders) {
    data.leaders = data.leaders.map(leader => ({
      ...leader, anchor: translate(leader.anchor), ...(leader.knee ? { knee: translate(leader.knee) } : {}),
    }));
  }
  if (data.points && (data.coordinateSpace === 'page' ||
    (data.coordinateSpace !== 'rect-local' && annotation.type !== 'line' && annotation.type !== 'arrow'))) {
    data.points = movePairs(data.points);
  }
  else if (data.points && s !== 1) data.points = data.points.map(value => value * s);
  if (data.paths) data.paths = data.paths.map(movePairs);
  if (s !== 1) {
    for (const key of ['fontSize', 'borderWidth', 'borderRadius', 'shelfLength', 'cloudArcRadius'] as const) {
      if (typeof data[key] === 'number') data[key] = data[key] * s;
    }
    if (typeof data.dimensionScale === 'number') data.dimensionScale /= s;
  }
  const translated = { ...annotation, rect, data };
  data.normalizedGeometry = normalizeAnnotationGeometry(translated, {
    width: change.displayWidth, height: change.displayHeight,
  });
  return translated;
}

function writerShift(change: PageCropChange) {
  const oldHeight = (change.rotation % 180 ? change.previous.width : change.previous.height) * change.userUnit;
  return { x: change.shift.x, y: change.displayHeight - oldHeight * (change.contentScale ?? 1) - change.shift.y };
}

function moveWriterRect(rect: WriterElementV2['rect'], change: PageCropChange) {
  const shift = writerShift(change);
  const s = change.contentScale ?? 1;
  return { x: rect.x * s + shift.x, y: rect.y * s + shift.y, width: rect.width * s, height: rect.height * s };
}

function writerBasis(change: PageCropChange) {
  return { x: change.next.x, y: change.next.y, rotation: change.rotation, userUnit: change.userUnit,
    width: change.displayWidth, height: change.displayHeight };
}

export function remapCropWriter(element: WriterElementV2, changes: ReadonlyMap<number, PageCropChange>): WriterElementV2 {
  const change = changes.get(element.pageIndex);
  const slots = element.pdfFlowSlots;
  if (!change && !slots?.some(slot => changes.has(slot.pageIndex))) return element;
  const anchor = element.callout?.anchorPoint;
  const shift = change ? writerShift(change) : null;
  const s = change?.contentScale ?? 1;
  return {
    ...element,
    ...(s === 1 ? {} : scaleWriterAppearance(element, s)),
    rect: change ? moveWriterRect(element.rect, change) : element.rect,
    ...(change && element.pdfFlowBasis ? { pdfFlowBasis: writerBasis(change) } : {}),
    ...(shift && anchor && element.callout ? { callout: { ...element.callout, anchorPoint: { x: anchor.x * s + shift.x, y: anchor.y * s + shift.y }, leaderWidth: element.callout.leaderWidth * s } } : {}),
    ...(slots ? { pdfFlowSlots: slots.map(slot => {
      const slotChange = changes.get(slot.pageIndex);
      return slotChange ? { ...slot, rect: moveWriterRect(slot.rect, slotChange), basis: writerBasis(slotChange) } : slot;
    }) } : {}),
  };
}

function scaleWriterAppearance(element: WriterElementV2, scale: number): Partial<WriterElementV2> {
  const size = (value?: number) => typeof value === 'number' ? value * scale : undefined;
  const scaledCell = (style?: WriterTableCellStyle): WriterTableCellStyle | undefined => {
    if (!style) return undefined;
    const sides = style.borders;
    const border = (value: NonNullable<WriterTableCellStyle['borders']>['top']) => value && { ...value, width: size(value.width) };
    return {
      ...style, fontSize: size(style.fontSize), padding: size(style.padding),
      ...(sides ? { borders: { top: border(sides.top), right: border(sides.right), bottom: border(sides.bottom), left: border(sides.left) } } : {}),
    };
  };
  const table = element.tableData;
  let json = element.editorStateJson;
  if (json) {
    try {
      const tree = JSON.parse(json) as unknown;
      const walk = (entry: unknown): void => {
        if (!entry || typeof entry !== 'object') return;
        if (Array.isArray(entry)) { entry.forEach(walk); return; }
        const values = entry as Record<string, unknown>;
        if (typeof values.style === 'string') {
          values.style = values.style.replace(/([+-]?(?:\d+\.?\d*|\.\d+))(px|pt)\b/g, (_match, number: string, unit: string) => (Number(number) * scale) + unit);
        }
        for (const key of ['width', 'height', 'fontSize', 'padding', 'indentPt', 'tabWidth'] as const) {
          if (typeof values[key] === 'number') values[key] = values[key] * scale;
        }
        if (Array.isArray(values.children)) values.children.forEach(walk);
        if (values.root) walk(values.root);
      };
      walk(tree);
      json = JSON.stringify(tree);
    } catch {
      // Keep the source serialized edit intact when an unknown payload can't be parsed.
    }
  }
  return {
    editorStateJson: json,
    style: { ...element.style, fontSize: (element.style.fontSize ?? 14) * scale, padding: size(element.style.padding), borderWidth: size(element.style.borderWidth) },
    ...(table ? { tableData: {
      ...table, defaultCellStyle: scaledCell(table.defaultCellStyle), headerCellStyle: scaledCell(table.headerCellStyle),
      columns: table.columns.map(column => ({ ...column, width: size(column.width), style: scaledCell(column.style) })),
      rows: table.rows.map(row => ({ ...row, height: size(row.height), cells: row.cells.map(cell => ({
        ...cell, style: scaledCell(cell.style), runs: cell.runs?.map(run =>
          typeof run.size === 'number' ? { ...run, size: run.size * scale } : run),
      })) })),
    } } : {}),
  };
}
