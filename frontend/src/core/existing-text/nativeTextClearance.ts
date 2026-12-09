import { multiplyTransforms, readNumericMatrix, type PdfContentTransform, type PdfNumberOperand } from '@/core/pdf-content-stream';
import { getExistingTextPageProgram } from './existingTextPageProgram';
import type { IndependentTextShow } from './independentTextShow';
import type { ExistingTextPageSpaceCandidate } from './pageSpaceTextWalker';
import type { ExistingTextContentStreamReadResult } from './provenanceTypes';

export interface PageRect {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

export type FontBox = readonly [number, number, number, number];

export interface NativeTextPaintResources {
  opaqueGraphicsStates: ReadonlySet<string>;
  hasVerifiedBlankWinAnsiSpace?: (fontResourceName: string) => boolean;
  xObjects: ReadonlyMap<string, { bounds: PageRect; matrix: PdfContentTransform }>;
}

export type NativeTextClearance =
  | { status: 'clear'; availablePt: number; requiredPt: number }
  | { status: 'blocked'; availablePt: number; requiredPt: number; reason: string; visibilityBoundary?: true }
  | { status: 'unproved'; reason: string };

interface ClipRect extends PageRect {
  winding: number;
}

interface Clip {
  bounds: PageRect;
  rectangles?: readonly ClipRect[];
  evenOdd?: boolean;
}

interface Graphics {
  matrix: PdfContentTransform;
  clips: readonly Clip[];
  bounds: PageRect;
  width: number;
  cap: number;
  miter: number;
  renderingMode: number;
  unknownState: boolean;
  solidFill: boolean;
  whiteFill: boolean;
  fillRgb?: readonly [number, number, number];
}

type Point = readonly [number, number];

interface Path {
  bounds: PageRect | null;
  rectangles: ClipRect[];
  otherSubpaths: boolean;
  segments: number;
  linear?: { vertices: Point[]; closed: boolean };
}

/** A physical fill occurrence from the shared raw graphics-state interpreter.
 * The path start/paint indexes refer to the original decoded page program. */
export interface NativeRectPaintOccurrence {
  pathStartIndex: number;
  paintIndex: number;
  bounds: PageRect;
  visibleBounds: PageRect;
  matrix: PdfContentTransform;
  fillRgb: readonly [number, number, number];
}

interface Paint {
  bounds: PageRect;
  operatorIndex: number;
  kind: string;
  unknown?: boolean;
  background?: Graphics;
}

// The proof includes a margin around conservative font and path bounds.
const INK_MARGIN_PT = 0.1;
const MAX_CLIP_RECTANGLES = 32;
const fillOperators = new Set(['f', 'F', 'f*']);
const strokeOperators = new Set(['S', 's', 'B', 'B*', 'b', 'b*']);
const textStateOperators = new Set(['Tf', 'Tc', 'Tw', 'Tz', 'TL', 'Ts', 'Tm', 'Td', 'TD', 'T*']);
const neutralOperators = new Set(['d', 'j', 'i', 'ri', 'G', 'RG', 'K', 'SC', 'SCN',
  'BMC', 'BDC', 'EMC', 'MP', 'DP', 'BX', 'EX']);

function emptyPath(): Path {
  return { bounds: null, rectangles: [], otherSubpaths: false, segments: 0 };
}

function validRect(rect: PageRect) {
  return Object.values(rect).every(Number.isFinite) && rect.left < rect.right && rect.bottom < rect.top;
}

function intersection(a: PageRect, b: PageRect): PageRect {
  return { left: Math.max(a.left, b.left), bottom: Math.max(a.bottom, b.bottom),
    right: Math.min(a.right, b.right), top: Math.min(a.top, b.top) };
}

function contains(a: PageRect, b: PageRect) {
  return a.left <= b.left && a.right >= b.right && a.bottom <= b.bottom && a.top >= b.top;
}

function extend(a: PageRect | null, b: PageRect): PageRect {
  if (!a) return b;
  return { left: Math.min(a.left, b.left), bottom: Math.min(a.bottom, b.bottom),
    right: Math.max(a.right, b.right), top: Math.max(a.top, b.top) };
}

function inflate(rect: PageRect, x: number, y: number): PageRect {
  return { left: rect.left - x, bottom: rect.bottom - y, right: rect.right + x, top: rect.top + y };
}

function strokePadding(graphics: Graphics, simple: boolean): [number, number] {
  if (graphics.width === 0) return [0.5, 0.5];
  const [a, b, c, d] = graphics.matrix;
  const factor = simple ? (graphics.cap === 2 ? Math.SQRT2 : 1) : Math.max(Math.SQRT2, graphics.miter);
  const half = graphics.width * factor / 2;
  return [half * Math.hypot(a, c), half * Math.hypot(b, d)];
}

function addPoints(path: Path, coordinates: readonly number[], [a, b, c, d, e, f]: PdfContentTransform) {
  for (let index = 0; index < coordinates.length; index += 2) {
    const x = a * coordinates[index] + c * coordinates[index + 1] + e;
    const y = b * coordinates[index] + d * coordinates[index + 1] + f;
    path.bounds = extend(path.bounds, { left: x, bottom: y, right: x, top: y });
  }
}

/** A single four-corner rectangle, also commonly emitted as m/l/l/l [h].
 * Work in page space and accept only exact axis alignment. The clip fill
 * closes the subpath, but a stroke requires actual closure (h or s).
 */
function linearRectangle(path: Path): ClipRect | undefined {
  const vertices = path.linear?.vertices;
  if (!vertices || vertices.length !== 4 || !path.bounds || !validRect(path.bounds)) return;
  const { left, bottom, right, top } = path.bounds;
  const seen = new Set<number>();
  let winding = 0;
  for (let i = 0; i < 4; i += 1) {
    const [x, y] = vertices[i];
    const [nx, ny] = vertices[(i + 1) % 4];
    if ((x !== left && x !== right) || (y !== bottom && y !== top) ||
        (x === nx) === (y === ny)) return;
    seen.add((x === right ? 1 : 0) + (y === top ? 2 : 0));
    // Normalize before computing winding so a large translated origin
    // cannot cancel the area of a much smaller rectangle.
    winding += Number(x === right) * Number(ny === top) - Number(nx === right) * Number(y === top);
  }
  if (seen.size !== 4 || Math.abs(winding) !== 2) return;
  return { ...path.bounds, winding: Math.sign(winding) };
}

function evaluateBoundary(
  boundary: { right: number; kind: string; visibilityBoundary?: true }, origin: number, required: number,
): NativeTextClearance {
  const availablePt = Math.max(0, boundary.right - origin);
  if (required > availablePt) {
    return { status: 'blocked', availablePt, requiredPt: required,
      ...(boundary.visibilityBoundary && { visibilityBoundary: true }),
      reason: `${boundary.kind} limits the available space to ${availablePt.toFixed(2)} pt. The replacement needs ${required.toFixed(2)} pt including ink clearance.` };
  }
  return { status: 'clear', availablePt, requiredPt: required };
}

function fontInk(
  render: PdfContentTransform, box: FontBox | undefined, origins: readonly [number, number] | null,
): PageRect | undefined {
  const [sx, b, c, sy, x, y] = render;
  const length = Math.hypot(sx, b);
  if (!box || !origins || length === 0) return;
  const [left, bottom, right, top] = box;
  const [first, last] = origins;
  const [dx, dy] = [sx / length, b / length];
  const ink = {
    left: x + Math.min(first * dx, last * dx) + (Math.min(sx * left, sx * right) + Math.min(c * bottom, c * top)) / 1000,
    right: x + Math.max(first * dx, last * dx) + (Math.max(sx * left, sx * right) + Math.max(c * bottom, c * top)) / 1000,
    bottom: y + Math.min(first * dy, last * dy) + (Math.min(b * left, b * right) + Math.min(sy * bottom, sy * top)) / 1000,
    top: y + Math.max(first * dy, last * dy) + (Math.max(b * left, b * right) + Math.max(sy * bottom, sy * top)) / 1000,
  };
  return validRect(ink) ? ink : undefined;
}

// Partition a rectangular clip into cells. The winding count is constant
// inside each cell, including when a second rectangle cuts an even-odd hole.
function clipRightEdge(clip: Clip, band: PageRect): number | undefined {
  const rects = clip.rectangles;
  if (!rects) return undefined;
  const cuts = (min: number, max: number, boundaries: number[]) =>
    [min, ...new Set(boundaries.filter((value) => min < value && value < max)), max].sort((a, b) => a - b);

  const right = clip.bounds.right;
  if (band.left < clip.bounds.left || right <= band.left ||
      band.bottom < clip.bounds.bottom || band.top > clip.bounds.top) return band.left;

  const xs = cuts(band.left, right, rects.flatMap((rect) => [rect.left, rect.right]));
  const ys = cuts(band.bottom, band.top, rects.flatMap((rect) => [rect.bottom, rect.top]));
  for (let col = 1; col < xs.length; col += 1) {
    const x = (xs[col - 1] + xs[col]) / 2;
    const active = rects.filter((rect) => rect.left < x && x < rect.right);
    for (let row = 1; row < ys.length; row += 1) {
      const y = (ys[row - 1] + ys[row]) / 2;
      const winding = active.reduce((sum, rect) =>
        rect.bottom < y && y < rect.top ? sum + rect.winding : sum, 0);
      if (clip.evenOdd ? winding % 2 === 0 : winding === 0) return xs[col - 1];
    }
  }
  return right;
}

function boundsForText(
  show: ExistingTextPageSpaceCandidate | undefined, fontBoxes: ReadonlyMap<string, FontBox>, graphics: Graphics,
): PageRect | undefined {
  const placement = show?.placement;
  const mode = graphics.renderingMode;
  if (graphics.unknownState || !show || !placement || placement.horizontalFontSize <= 0 ||
      placement.renderingMode !== mode || ![0, 1, 2].includes(mode)) return;
  const ink = fontInk(show.renderMatrix, fontBoxes.get(show.provenance.fontResourceName), placement.glyphOriginsPt);
  return ink && (mode === 0 ? ink : inflate(ink, ...strokePadding(graphics, false)));
}

function readPaint(
  operations: NonNullable<ReturnType<typeof getExistingTextPageProgram>>['operations'],
  shows: ReadonlyMap<number, ExistingTextPageSpaceCandidate>,
  fontBoxes: ReadonlyMap<string, FontBox>,
  pageBox: PageRect,
  targetIndex: number,
  resources?: NativeTextPaintResources,
  verifiedTextInk?: ReadonlyMap<number, PageRect | null>,
  regionSources?: ReadonlySet<number>,
  preciseGlyphInk?: ReadonlyMap<number, readonly PageRect[]>,
  collectRectPaint?: (paint: NativeRectPaintOccurrence) => void,
) {
  let graphics: Graphics = { matrix: [1, 0, 0, 1, 0, 0], clips: [], bounds: pageBox,
    width: 1, cap: 0, miter: 10, renderingMode: 0, unknownState: false, solidFill: true, whiteFill: false, fillRgb: [0, 0, 0] };
  let atTarget: Graphics | undefined;
  const sourceStates = new Map<number, Graphics>();
  const stack: Graphics[] = [];
  const paint: Paint[] = [];
  let path = emptyPath();
  let pathStartIndex: number | undefined;
  let pendingClip: 'W' | 'W*' | undefined;
  let pendingTextClip = false;

  function mark(bounds: PageRect | undefined, index: number, kind: string, background?: Graphics) {
    const visible = bounds ? intersection(bounds, graphics.bounds) : graphics.bounds;
    if (validRect(visible)) paint.push({ bounds: visible, operatorIndex: index, kind, unknown: !bounds, background });
  }

  function clipPath() {
    const bounds = path.bounds ? intersection(graphics.bounds, path.bounds) : { left: 0, bottom: 0, right: 0, top: 0 };
    const linear = linearRectangle(path);
    const rectangles = linear ? [linear]
      : !path.otherSubpaths && path.rectangles.length <= MAX_CLIP_RECTANGLES ? path.rectangles : undefined;
    graphics = { ...graphics, bounds, clips: [...graphics.clips, { bounds, rectangles, evenOdd: pendingClip === 'W*' }] };
  }

  for (const [index, operation] of operations.entries()) {
    const { operator, operands } = operation;
    const numbers = operands.every((value): value is PdfNumberOperand => value.kind === 'number' && Number.isFinite(value.value))
      ? operands.map((value) => value.value) : null;

    if (index === targetIndex) atTarget = graphics;
    if (regionSources?.has(index)) sourceStates.set(index, graphics);
    if (operator === 'n' || fillOperators.has(operator) || strokeOperators.has(operator)) {
      if (path.bounds && !Object.values(path.bounds).every(Number.isFinite)) return null;
      if (operator !== 'n' && path.bounds) {
        const bounds = path.bounds;
        if (strokeOperators.has(operator)) {
          const [a, b, c, d] = graphics.matrix;
          const closedLinear = (path.linear?.closed || operator === 's') && linearRectangle(path);
          const rectangle = ((!path.otherSubpaths && path.rectangles.length === 1 && path.segments === 4) ||
            Boolean(closedLinear)) && b === 0 && c === 0 && a !== 0 && d !== 0;
          const [padX, padY] = strokePadding(graphics, path.segments <= 1 || rectangle);
          if (graphics.unknownState) {
            mark(undefined, index, 'Drawing paint');
          } else if (rectangle && (operator === 'S' || operator === 's')) {
            // An outlined frame paints four edges. Its interior can still be clear.
            for (const edge of [{ ...bounds, right: bounds.left }, { ...bounds, left: bounds.right },
              { ...bounds, top: bounds.bottom }, { ...bounds, bottom: bounds.top }]) {
              mark(inflate(edge, padX, padY), index, 'Drawing paint');
            }
          } else {
            mark(inflate(bounds, padX, padY), index, 'Drawing paint');
          }
        } else {
          // Both re and a four-corner closed path can paint a solid rectangle.
          const rectangle = (!path.otherSubpaths && path.rectangles.length === 1) ||
            (path.linear?.closed && Boolean(linearRectangle(path)));
          const background = rectangle &&
            !graphics.unknownState && graphics.solidFill ? graphics : undefined;
          mark(bounds, index, 'Drawing paint', background);
          if (collectRectPaint && rectangle && graphics.fillRgb && !graphics.unknownState &&
              !pendingClip && pathStartIndex !== undefined &&
              // Do not wrap a path containing state changes, text, clipping
              // or another source object. Only its construction and paint.
              operations.slice(pathStartIndex, index).every(op => ['m','l','h','re'].includes(op.operator))) {
            const visibleBounds = intersection(bounds, graphics.bounds);
            // Existing rectangular clip interpreter proves the visible hit area.
            if (validRect(visibleBounds) && graphics.clips.every(clip =>
                clip.rectangles !== undefined && clipRightEdge(clip, visibleBounds)! >= visibleBounds.right)) {
              collectRectPaint({ pathStartIndex, paintIndex: index, bounds, visibleBounds,
                matrix: [...graphics.matrix], fillRgb: graphics.fillRgb });
            }
          }
        }
      }
      if (pendingClip) clipPath();
      path = emptyPath();
      pathStartIndex = undefined;
      pendingClip = undefined;
      continue;
    }

    switch (operator) {
      case 'q':
        stack.push(graphics);
        break;
      case 'Q': {
        const saved = stack.pop();
        if (!saved) return null;
        graphics = saved;
        break;
      }
      case 'cm': {
        const matrix = readNumericMatrix(operands);
        if (!matrix || !matrix.every(Number.isFinite)) return null;
        const composed = multiplyTransforms(matrix, graphics.matrix);
        if (!composed.every(Number.isFinite)) return null;
        graphics = { ...graphics, matrix: composed };
        break;
      }
      case 're': {
        if (numbers?.length !== 4) return null;
        pathStartIndex ??= index;
        path.linear = undefined;
        const [x, y, width, height] = numbers;
        const [a, b, c, d, e, f] = graphics.matrix;
        addPoints(path, [x, y, x + width, y, x + width, y + height, x, y + height], graphics.matrix);
        path.segments += 4;
        if (b === 0 && c === 0) {
          const x1 = a * x + e;
          const x2 = a * (x + width) + e;
          const y1 = d * y + f;
          const y2 = d * (y + height) + f;
          const rect = { left: Math.min(x1, x2), right: Math.max(x1, x2),
            bottom: Math.min(y1, y2), top: Math.max(y1, y2), winding: Math.sign((x2 - x1) * (y2 - y1)) };
          if (validRect(rect)) path.rectangles.push(rect);
        } else path.otherSubpaths = true;
        break;
      }
      case 'm':
      case 'l':
      case 'c':
      case 'v':
      case 'y':
      case 'h': {
        const operandCount = operator === 'h' ? 0 : operator === 'c' ? 6 : ['v', 'y'].includes(operator) ? 4 : 2;
        if (numbers?.length !== operandCount) return null;
        pathStartIndex ??= index;
        const [a, b, c, d, e, f] = graphics.matrix;
        const [x, y] = numbers;
        const point: Point = [a * x + c * y + e, b * x + d * y + f];
        if (operator === 'm' && !path.bounds && !path.otherSubpaths) {
          path.linear = { vertices: [point], closed: false };
        } else if (operator === 'l' && path.linear && !path.linear.closed && path.linear.vertices.length < 4) {
          path.linear.vertices.push(point);
        } else if (operator === 'h' && path.linear && !path.linear.closed) {
          path.linear.closed = true;
        } else {
          path.linear = undefined;
        }
        addPoints(path, numbers, graphics.matrix);
        path.otherSubpaths = true;
        if (operator !== 'm') path.segments += 1;
        break;
      }
      case 'W':
      case 'W*':
        if (pendingClip || operands.length !== 0) return null;
        pendingClip = operator;
        break;
      case 'gs': {
        if (operands.length !== 1 || operands[0].kind !== 'name' ||
            !resources?.opaqueGraphicsStates.has(operands[0].name)) {
          graphics = { ...graphics, unknownState: true };
        }
        break;
      }
      case 'Do': {
        const object = operands.length === 1 && operands[0].kind === 'name'
          ? resources?.xObjects.get(operands[0].name) : undefined;
        const footprint = emptyPath();
        if (object) {
          const { left, bottom, right, top } = object.bounds;
          addPoints(footprint, [left, bottom, right, bottom, right, top, left, top],
            multiplyTransforms(object.matrix, graphics.matrix));
        }
        mark(footprint.bounds && validRect(footprint.bounds) ? footprint.bounds : undefined, index, 'Drawing object');
        break;
      }
      case 'w':
      case 'M':
      case 'J':
      case 'Tr': {
        if (numbers?.length !== 1 || numbers[0] < 0) return null;
        const key = { w: 'width', M: 'miter', J: 'cap', Tr: 'renderingMode' }[operator];
        graphics = { ...graphics, [key]: numbers[0] };
        break;
      }
      case 'g':
      case 'rg':
      case 'k':
        graphics = { ...graphics, solidFill: true,
          fillRgb: numbers?.every(n => n >= 0 && n <= 1) ?
            operator === 'g' && numbers.length === 1 ? [numbers[0], numbers[0], numbers[0]] :
            operator === 'rg' && numbers.length === 3 ? [numbers[0], numbers[1], numbers[2]] :
            undefined : undefined,
          whiteFill: operator === 'g' ? numbers?.length === 1 && numbers[0] === 1
            : operator === 'rg' ? numbers?.length === 3 && numbers.every(n => n === 1)
            : numbers?.length === 4 && numbers.every(n => n === 0) };
        break;
      case 'cs':
      case 'CS':
      case 'sc':
      case 'scn':
        graphics = { ...graphics, solidFill: false, whiteFill: false, fillRgb: undefined };
        break;
      case 'BT':
        pendingTextClip = false;
        break;
      case 'ET':
        if (pendingTextClip) graphics = { ...graphics, clips: [...graphics.clips, { bounds: graphics.bounds }] };
        break;
      case 'Tj':
      case 'TJ':
      case "'":
      case '"': {
        const show = shows.get(index);
        // An adjustment-only array advances the cursor without painting.
        const items = operands[0]?.kind === 'array' ? operands[0].items : operands;
        if (items.every((value) => value.kind === 'number' ||
            (value.kind === 'literal-string' || value.kind === 'hex-string') && value.bytes.length === 0)) break;
        if (graphics.renderingMode >= 4 || graphics.unknownState) pendingTextClip = true;
        // A blank glyph still advances the text matrix (the text walker
        // handles that separately) and qualifies only in normal paint modes.
        if (!graphics.unknownState && [0, 1, 2].includes(graphics.renderingMode) &&
            show?.placement?.renderingMode === graphics.renderingMode &&
            items.every((value) => value.kind === 'number' ||
              (value.kind === 'literal-string' || value.kind === 'hex-string') &&
              value.bytes.every((byte) => byte === 0x20)) &&
            resources?.hasVerifiedBlankWinAnsiSpace?.(show.provenance.fontResourceName)) break;
        if (index !== targetIndex && !regionSources?.has(index) && ![3, 7].includes(graphics.renderingMode)) {
          const glyphs = !graphics.unknownState && graphics.renderingMode === 0
            && show?.placement?.renderingMode === 0 ? preciseGlyphInk?.get(index) : undefined;
          if (glyphs !== undefined) {
            for (const glyph of glyphs) mark(inflate(glyph, INK_MARGIN_PT, INK_MARGIN_PT), index, 'Nearby text');
            break;
          }
          const verified = !graphics.unknownState && graphics.renderingMode === 0 &&
            show?.placement?.renderingMode === 0 ? verifiedTextInk?.get(index) : undefined;
          if (verified === null) break;
          mark(verified ?? boundsForText(show, fontBoxes, graphics), index, 'Nearby text');
        }
        break;
      }
      default:
        if (!textStateOperators.has(operator) && !neutralOperators.has(operator)) {
          mark(undefined, index, `PDF operator ${operator}`);
        }
        break;
    }
  }
  if (!atTarget || stack.length !== 0 || pendingClip) return null;
  return { atTarget, paint, sourceStates };
}

export function proveNativeTextClearance(input: {
  content: ExistingTextContentStreamReadResult;
  target: IndependentTextShow;
  replacementOriginsPt: [number, number];
  replacementAdvancePt: number;
  replacementFontBox?: FontBox;
  verifiedTextInk?: ReadonlyMap<number, PageRect | null>;
  pageBox: PageRect;
  annotations: readonly PageRect[];
  fontBoxes: ReadonlyMap<string, FontBox>;
  resources?: NativeTextPaintResources;
}): NativeTextClearance {
  const { content, target, fontBoxes, pageBox } = input;
  const originX = target.renderMatrix[4];
  const ink = fontInk(target.renderMatrix, input.replacementFontBox ?? fontBoxes.get(target.provenance.fontResourceName), input.replacementOriginsPt);
  const program = getExistingTextPageProgram(content);
  const [sx, b, c, sy] = target.renderMatrix;
  if (!ink || sx * sy - b * c <= 0 ||
      target.placement.renderingMode !== 0 || !program || !validRect(pageBox)) {
    return { status: 'unproved', reason: 'The font ink bounds or graphics state could not be verified for this expansion.' };
  }

  const band = inflate(ink, INK_MARGIN_PT, INK_MARGIN_PT);
  const axisAligned = sx > 0 && sy > 0 && b === 0 && c === 0;
  if (axisAligned) band.right = Math.max(band.right, originX + input.replacementAdvancePt);
  else {
    const baselineLength = Math.hypot(sx, b);
    const endX = originX + sx / baselineLength * input.replacementAdvancePt;
    const endY = target.renderMatrix[5] + b / baselineLength * input.replacementAdvancePt;
    band.left = Math.min(band.left, endX);
    band.right = Math.max(band.right, endX);
    band.bottom = Math.min(band.bottom, endY);
    band.top = Math.max(band.top, endY);
    if (!contains(pageBox, band)) {
      return { status: 'blocked', availablePt: 0, requiredPt: input.replacementAdvancePt,
        visibilityBoundary: true, reason: 'The replacement crosses the PDF page boundary.' };
    }
  }
  const requiredPt = band.right - originX;
  const shows = new Map<number, ExistingTextPageSpaceCandidate>();
  for (const show of program.shows) {
    if (show.placement) shows.set(show.placement.operationIndex, show);
  }

  const geometry = readPaint(program.operations, shows, fontBoxes, pageBox, target.placement.operationIndex, input.resources, input.verifiedTextInk);
  if (!geometry || geometry.atTarget.unknownState) {
    return { status: 'unproved', reason: 'The selected PDF graphics state could not be verified for this expansion.' };
  }

  const { paint, atTarget } = geometry;
  let boundary: { right: number; kind: string; visibilityBoundary?: true } = { right: pageBox.right, kind: 'The page boundary', visibilityBoundary: true };
  if (!contains({ ...pageBox, right: Math.max(pageBox.right, band.right) }, band)) {
    boundary.right = band.left;
  }
  for (const clip of atTarget.clips) {
    const right = clipRightEdge(clip, band);
    if (right === undefined) {
      return { status: 'unproved', reason: 'The clip around the selected text could not be measured for expansion.' };
    }
    if (right < boundary.right) boundary = { right, kind: 'The text clip boundary', visibilityBoundary: true };
  }
  if (band.right > boundary.right) return evaluateBoundary(boundary, originX, requiredPt);
  if (!axisAligned) {
    // The oriented ink envelope is inside the known page/clip boundaries.
    // The left-to-right collision scanner below is only valid for axis-aligned text.
    return { status: 'unproved', reason: 'Check nearby drawing marks around the transformed text.' };
  }

  const protectedMarks: Paint[] = [
    ...paint,
    ...input.annotations.map((bounds) => ({ bounds, operatorIndex: Infinity, kind: 'A page annotation' })),
  ];
  for (const mark of protectedMarks) {
    const box = mark.bounds;
    if (box.right <= band.left || box.bottom >= band.top || box.top <= band.bottom || box.left >= boundary.right) continue;
    if (mark.background && mark.operatorIndex < target.placement.operationIndex &&
        box.left <= band.left && box.bottom <= band.bottom && box.top >= band.top) {
      const backgroundEdge = Math.min(box.right, ...mark.background.clips.map((clip) => clipRightEdge(clip, band) ?? -Infinity));
      if (backgroundEdge > band.left) {
        if (backgroundEdge < boundary.right) boundary = { right: backgroundEdge, kind: 'The background edge' };
        continue;
      }
    }
    if (mark.unknown && box.left < band.right) {
      return { status: 'unproved', reason: `${mark.kind} in the replacement area could not be bounded.` };
    }
    boundary = { right: box.left, kind: mark.kind };
  }

  return evaluateBoundary(boundary, originX, requiredPt);
}

/** Reject a new crossing of a known page or clip boundary. This is not a
 * general placement/paint-clearance proof: an irregular clip's interior
 * and overlapping artwork are not certified by this guard. */
export function existingTextMoveBoundaryIssue(input: {
  content: ExistingTextContentStreamReadResult;
  target: IndependentTextShow;
  pageBox: PageRect;
  fontBoxes: ReadonlyMap<string, FontBox>;
  dx: number;
  dy: number;
}): string | undefined {
  const { content, target, pageBox, fontBoxes, dx, dy } = input;
  const ink = fontInk(target.renderMatrix, fontBoxes.get(target.provenance.fontResourceName),
    target.placement.glyphOriginsPt);
  // Use the source advance as a fallback for fonts without a verified box.
  // This catches a moved baseline crossing a known boundary; it does not
  // claim to measure the glyph outlines of these fonts.
  const [a, b, , , x, y] = target.renderMatrix;
  const length = Math.hypot(a, b);
  const advance = target.placement.advancePt;
  if (!ink && (!(length > 0) || advance === null || !Number.isFinite(advance))) return;
  const endX = x + a / length * (advance ?? 0);
  const endY = y + b / length * (advance ?? 0);
  const source = ink ?? inflate({
    left: Math.min(x, endX), right: Math.max(x, endX),
    bottom: Math.min(y, endY), top: Math.max(y, endY),
  }, 0.01, 0.01);
  const destination = {
    left: source.left + dx, right: source.right + dx,
    bottom: source.bottom + dy, top: source.top + dy,
  };
  if (contains(pageBox, source) && !contains(pageBox, destination)) {
    return 'Moving this text would cross the visible page boundary.';
  }

  const program = getExistingTextPageProgram(content);
  if (!program) return;
  const shows = new Map<number, ExistingTextPageSpaceCandidate>();
  for (const show of program.shows) {
    if (show.placement) shows.set(show.placement.operationIndex, show);
  }
  const atTarget = readPaint(program.operations, shows, fontBoxes, pageBox,
    target.placement.operationIndex)?.atTarget;
  if (!atTarget) return;
  for (const clip of atTarget.clips) {
    const fits = (rect: PageRect) => {
      if (clip.rectangles === undefined) return contains(clip.bounds, rect);
      const edge = clipRightEdge(clip, rect);
      return edge !== undefined && rect.right <= edge;
    };
    if (fits(source) && !fits(destination)) {
      return 'Moving this text would cross its PDF clip boundary.';
    }
  }
}


/** A regional replacement may paint only here. Source glyphs are excised,
 * so no opaque patch is used to hide content or annotations. */
export function prepareExistingTextReflowClearance(input: {
  content: ExistingTextContentStreamReadResult;
  sources: readonly IndependentTextShow[];
  region: PageRect;
  pageBox: PageRect;
  fontBoxes: ReadonlyMap<string, FontBox>;
  preciseGlyphInk: ReadonlyMap<number, readonly PageRect[]>;
  annotations: readonly PageRect[];
  resources: NativeTextPaintResources;
}): { issue: string } | { checkLine: (ink: PageRect) => { issue: string; blockingBottom?: number } | undefined } {
  const { content, sources, region, pageBox, fontBoxes, resources, annotations, preciseGlyphInk } = input;
  const intersects = (a: PageRect, b: PageRect) => validRect(intersection(a, b));
  if (!validRect(region) || !validRect(pageBox) || !contains(pageBox, region)) {
    return { issue: 'The reflow box crosses the page boundary.' };
  }
  const program = getExistingTextPageProgram(content);
  if (!program || sources.length < 1) return { issue: 'The page paint order could not be verified.' };
  const targets = new Set(sources.map(s => s.placement.operationIndex));
  if (targets.size !== sources.length) return { issue: 'The same PDF text show is selected more than once.' };
  const shows = new Map(program.shows.flatMap(s => s.placement ? [[s.placement.operationIndex, s] as const] : []));
  const first = Math.min(...targets);
  const geometry = readPaint(program.operations, shows, fontBoxes, pageBox, first, resources, undefined, targets, preciseGlyphInk);
  if (!geometry) return { issue: 'The page paint order or graphics state could not be verified.' };
  const oldInk: PageRect[] = [];
  for (const source of sources) {
    const index = source.placement.operationIndex;
    const g = geometry.sourceStates.get(index);
    if (!g || g.unknownState || g.renderingMode !== 0 || g.clips.some(clip => !clip.rectangles)) {
      return { issue: 'The selected text has clipping or a graphics state that cannot be verified.' };
    }
    let ink = preciseGlyphInk.get(index);
    if (ink === undefined) {
      const broad = fontInk(source.renderMatrix, fontBoxes.get(source.provenance.fontResourceName), source.placement.glyphOriginsPt);
      if (!broad) return { issue: 'The original text has no verified glyph bounds.' };
      ink = [broad];
    }
    // Intersect with the outer clip bound, never assuming that the clip has
    // removed more paint than can be proved. Blank glyphs contribute no ink.
    for (const glyph of ink) {
      const visible = intersection(inflate(glyph, INK_MARGIN_PT, INK_MARGIN_PT), g.bounds);
      if (!validRect(visible)) continue;
      if (!contains(region, visible)) return { issue: 'The reflow box does not fully enclose the original text. Enlarge it.' };
      oldInk.push(visible);
    }
  }
  if (!oldInk.length) return { issue: 'The selected original text has no visible, verified paint.' };
  if (annotations.some(rect => oldInk.some(box => intersects(rect, box)))) {
    return { issue: 'The selected source text touches a PDF annotation.' };
  }
  const marks: Paint[] = [
    ...geometry.paint,
    ...annotations.map(bounds => ({ bounds, operatorIndex: Infinity, kind: 'A PDF annotation' })),
  ];
  return {
    checkLine(ink) {
      const box = inflate(ink, INK_MARGIN_PT, INK_MARGIN_PT);
      if (!validRect(box) || !contains(region, box)) {
        return { issue: 'The proposed text cannot be drawn completely within the reflow box.' };
      }
      let blockingBottom = Infinity;
      let kind: string | undefined;
      for (const mark of marks) {
        if (!intersects(mark.bounds, box)) continue;
        if (mark.background?.whiteFill && mark.operatorIndex < first && !mark.unknown && contains(mark.bounds, box)
          && mark.background.clips.every(clip => (clipRightEdge(clip, box) ?? -Infinity) >= box.right)) continue;
        if (mark.bounds.bottom < blockingBottom) {
          blockingBottom = mark.bounds.bottom;
          kind = mark.kind;
        }
      }
      return kind === undefined ? undefined : { issue: `${kind} touches the proposed text.`, blockingBottom };
    },
  };
}

/** Reuse the same page-space paint, CTM and clipping interpretation as
 * native text clearance. No PDF.js text/geometry reverse match. */
export function collectNativeRectPaint(content: ExistingTextContentStreamReadResult, pageBox: PageRect): NativeRectPaintOccurrence[] {
  const program = getExistingTextPageProgram(content);
  if (!program) return [];
  const found: NativeRectPaintOccurrence[] = [];
  const shows = new Map(program.shows.flatMap(show => show.placement ? [[show.placement.operationIndex, show] as const] : []));
  const parsed = readPaint(program.operations, shows, new Map(), pageBox, 0,
    undefined, undefined, undefined, undefined, paint => found.push(paint));
  return parsed ? found : [];
}
