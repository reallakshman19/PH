import type { Point2D } from '@/core/annotations/types';
import { bytesToLatin1, lexContentStream } from '@/core/pdf-content-stream/lexer';
import type { PdfRect } from './freeTextGeometry';

type Lib = typeof import('pdf-lib');
type Dict = import('pdf-lib').PDFDict;
type Doc = import('pdf-lib').PDFDocument;
type Stream = import('pdf-lib').PDFRawStream;
type Ref = import('pdf-lib').PDFRef;

const bodyName = 'PDFHubCalloutBody';
const styleOperators = new Set(['w', 'J', 'j', 'M', 'd', 'G', 'g', 'RG', 'rg', 'K', 'k', 'gs']);
const pathOperators = new Set(['m', 'l', 'h', 're', 'c', 'v', 'y']);
const pathEndOperators = new Set(['S', 's', 'B', 'B*', 'b', 'b*', 'f', 'F', 'f*', 'n']);

interface Path {
  points: Point2D[];
  operators: string;
  paint: string;
  start: number;
  end: number;
  style: string[];
}

function array(dict: Dict, key: string, length: number, lib: Lib): number[] | null {
  const values = dict.lookupMaybe(lib.PDFName.of(key), lib.PDFArray);
  if (!values || values.size() !== length) return null;
  const result = values.asArray().map((value) => {
    const resolved = dict.context.lookup(value);
    return resolved instanceof lib.PDFNumber ? resolved.asNumber() : NaN;
  });
  return result.every(Number.isFinite) ? result : null;
}

function points(values: readonly number[]): Point2D[] {
  return Array.from({ length: values.length / 2 }, (_, index) => ({ x: values[index * 2], y: values[index * 2 + 1] }));
}

function distance(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** A straight-line path is editable only in an unclipped, known form coordinate space. */
function readPaths(bytes: Uint8Array): Path[] | null {
  const content = bytesToLatin1(bytes);
  const { complete, tokens } = lexContentStream(content);
  if (!complete) return null;
  const paths: Path[] = [];
  const states: Array<{ style: string[]; supported: boolean }> = [];
  let state = { style: [] as string[], supported: true };
  let start = 0;
  let path: Path | undefined;
  for (const [index, token] of tokens.entries()) {
    if (token.kind !== 'word') continue;
    const op = token.raw;
    const operands = tokens.slice(start, index);
    const first = operands[0]?.rawStart ?? token.rawStart;
    start = index + 1;
    if (pathOperators.has(op)) {
      path ??= { points: [], operators: '', paint: '', start: first, end: 0, style: [] };
      path.operators += op;
      if ((op === 'm' || op === 'l') && operands.length === 2
        && operands.every((operand) => operand.numberValue !== undefined)) {
        path.points.push({ x: operands[0].numberValue!, y: operands[1].numberValue! });
      }
    } else if (pathEndOperators.has(op)) {
      if (path && state.supported && !operands.length && op !== 'n') {
        paths.push({ ...path, paint: op, end: token.rawEnd, style: state.style });
      }
      path = undefined;
    } else {
      // No operator may split a matched path. In particular, a clip followed
      // by a stroke must not be mistaken for a replaceable leader.
      if (path) path.operators += '?';
      if (op === 'q') states.push(state);
      else if (op === 'Q') {
        const previous = states.pop();
        if (!previous) return null;
        state = previous;
      } else if (styleOperators.has(op)) {
        const priorStyle = state.style;
        state = { ...state, style: [...priorStyle, content.slice(first, token.rawEnd)] };
      } else if (op === 'W' || op === 'W*' || op === 'CS' || op === 'cs' || op === 'SC'
        || op === 'SCN' || op === 'sc' || op === 'scn' || op === 'i' || op === 'ri'
        || (op === 'cm' && operands.map((operand) => operand.numberValue).join() !== '1,0,0,1,0,0')) {
        state = { ...state, supported: false };
      }
    }
  }
  return states.length === 0 ? paths : null;
}

export function originalCalloutBody(stream: Stream, lib: Lib): { ref: Ref; stream: Stream } | null {
  const name = lib.PDFName.of(bodyName);
  const marker = stream.dict.get(name);
  if (!(marker instanceof lib.PDFRef)) return null;
  const resources = stream.dict.lookupMaybe(lib.PDFName.of('Resources'), lib.PDFDict);
  const objects = resources?.lookupMaybe(lib.PDFName.of('XObject'), lib.PDFDict);
  const body = objects?.lookupMaybe(name, lib.PDFStream);
  if (objects?.get(name)?.toString() !== marker.toString() || !(body instanceof lib.PDFRawStream)) return null;
  return { ref: marker, stream: body };
}

function inspect(source: Dict, lib: Lib) {
  const key = lib.PDFName.of;
  const leader = array(source, 'CL', 6, lib) ?? array(source, 'CL', 4, lib);
  const rect = array(source, 'Rect', 4, lib);
  const ap = source.lookupMaybe(key('AP'), lib.PDFDict);
  const form = ap?.lookupMaybe(key('N'), lib.PDFStream);
  if (!leader || !rect || !(form instanceof lib.PDFRawStream) || ap?.keys().length !== 1
    || form.dict.get(key('Group'))) return null;
  const bbox = array(form.dict, 'BBox', 4, lib);
  const matrix = array(form.dict, 'Matrix', 6, lib);
  if (!bbox || (form.dict.get(key('Matrix')) && (!matrix || matrix[0] <= 0 || matrix[3] <= 0 || matrix[1] || matrix[2]))) return null;
  const scaleX = (bbox[2] - bbox[0]) / (rect[2] - rect[0]);
  const scaleY = (bbox[3] - bbox[1]) / (rect[3] - rect[1]);
  if (![scaleX, scaleY].every((factor) => factor > 0 && Number.isFinite(factor))) return null;
  const toForm = (point: Point2D): Point2D => ({
    x: bbox[0] + (point.x - rect[0]) * scaleX,
    y: bbox[1] + (point.y - rect[1]) * scaleY,
  });
  const toPage = (point: Point2D): Point2D => ({
    x: rect[0] + (point.x - bbox[0]) / scaleX,
    y: rect[1] + (point.y - bbox[1]) / scaleY,
  });
  const bytes = lib.decodePDFRawStream(form).decode();
  if (bytes.length > 128_000) return null;
  const paths = readPaths(bytes);
  if (!paths) return null;
  const expected = points(leader);
  const lineOps = 'm' + 'l'.repeat(expected.length - 1);
  const matches = paths.filter((path) =>
    path.points.length === path.operators.length && (path.paint === 'S' || path.paint === 's')
    && (path.operators === lineOps || (path.operators === lineOps + 'm'
      && distance(toPage(path.points[expected.length]), expected[0]) <= 1.5))
    && expected.every((point, index) => distance(toPage(path.points[index]), point) <= 1.5));
  if (matches.length > 1) return null;
  const line = matches[0];
  const ending = source.lookup(key('LE'));
  const lineEnding = ending instanceof lib.PDFArray ? ending.lookup(0) : ending;
  if (lineEnding && !(lineEnding instanceof lib.PDFName)) return null;
  const endingName = lineEnding?.toString();
  if (endingName && !['/OpenArrow', '/ClosedArrow', '/None'].includes(endingName)) return null;
  const matchingHeads = paths.filter((path) => path !== line && path.points.length === 3 && (path.operators === 'mll' || path.operators === 'mllh')
    && (endingName === '/ClosedArrow' ? ['B', 'B*', 'b', 'b*', 'f', 'f*'].includes(path.paint) : ['S', 's'].includes(path.paint))
    && distance(toPage(path.points[1]), expected[0]) <= 3
    && [path.points[0], path.points[2]].every((point) => distance(toPage(point), expected[0]) <= 24));
  const needsHead = endingName === '/OpenArrow' || endingName === '/ClosedArrow';
  if ((needsHead && matchingHeads.length !== 1) || (!needsHead && matchingHeads.length !== 0)) return null;
  if (!line && (needsHead || !(simpleBodyOnly(bytes)
    || (originalCalloutBody(form, lib) && bodyPlacement(bytes))))) return null;
  return { form, bbox, bytes, line, head: matchingHeads[0], expected, toForm, toPage };
}

export function nativeCalloutEditSupport(source: Dict, lib: Lib): { leader: boolean; resize: boolean } {
  const unsupported = { leader: false, resize: false };
  try {
    const basis = source.get(lib.PDFName.of('PDFHubBaseRect'));
    const angle = source.lookupMaybe(lib.PDFName.of('Rotate'), lib.PDFNumber)?.asNumber() ?? 0;
    if (!basis && angle % 360) return unsupported;
    if (!source.get(lib.PDFName.of('AP'))) {
      const hasLeader = Boolean(array(source, 'CL', 4, lib) ?? array(source, 'CL', 6, lib));
      return { leader: hasLeader, resize: hasLeader };
    }

    let base = source;
    if (basis) {
      base = source.clone();
      for (const key of ['Rect', 'CL', 'AP']) {
        const original = source.get(lib.PDFName.of('PDFHubBase' + key));
        if (!original) return unsupported;
        base.set(lib.PDFName.of(key), original);
      }
    }
    const artwork = inspect(base, lib);
    return { leader: Boolean(artwork?.line), resize: Boolean(artwork) };
  } catch {
    return unsupported;
  }
}

function format(value: number): string {
  return String(Number(value.toFixed(6)));
}

function paintPath(path: Path, coordinates: Point2D[]): string {
  const pointSteps = coordinates.map(({ x, y }, index) => [format(x), format(y), index === 0 || index === coordinates.length - 1
    && path.operators.endsWith('m') ? 'm' : 'l'].join(' '));
  if (path.operators.endsWith('h')) pointSteps.push('h');
  return ['q', ...path.style, ...pointSteps, path.paint, 'Q'].join('\n');
}

function simpleBodyOnly(bytes: Uint8Array): boolean {
  const { complete, tokens } = lexContentStream(bytesToLatin1(bytes));
  const allowed = new Set([
    'q', 'Q', 're', 'W', 'W*', 'n', 'S', 'f', 'F', 'f*', 'B', 'B*', ...styleOperators,
    'BT', 'ET', 'Tf', 'Tj', 'TJ', 'Td', 'TD', 'Tm', 'Tc', 'Tw', 'Tr', 'Ts', 'TL', 'Tz', 'T*', "'", '"',
  ]);
  return complete && tokens.some((token) => token.kind === 'word' && token.raw === 'BT')
    && tokens.every((token) => token.kind !== 'word' || allowed.has(token.raw));
}

interface BodyPlacement {
  scaleX: number;
  scaleY: number;
  x: number;
  y: number;
}

function bodyPlacement(bytes: Uint8Array, line?: Path, head?: Path): BodyPlacement | null {
  const content = bytesToLatin1(bytes);
  const prefix = [line ? paintPath(line, line.points) : '', head ? paintPath(head, head.points) : '', ''].join('\n');
  if (!content.startsWith(prefix)) return null;
  const match = /^q ([\d.]+) 0 0 ([\d.]+) (-?[\d.]+) (-?[\d.]+) cm \/PDFHubCalloutBody Do Q$/.exec(content.slice(prefix.length));
  if (!match) return null;
  const [scaleX, scaleY, x, y] = match.slice(1).map(Number);
  return [scaleX, scaleY, x, y].every(Number.isFinite) && scaleX > 0 && scaleY > 0
    ? { scaleX, scaleY, x, y } : null;
}

function moveArrowhead(head: Path, previous: Point2D[], next: Point2D[], toPage: (point: Point2D) => Point2D): Point2D[] {
  const oldAngle = Math.atan2(previous[1].y - previous[0].y, previous[1].x - previous[0].x);
  const newAngle = Math.atan2(next[1].y - next[0].y, next[1].x - next[0].x);
  const cos = Math.cos(newAngle - oldAngle);
  const sin = Math.sin(newAngle - oldAngle);
  return head.points.map((point) => {
    const original = toPage(point);
    const x = original.x - previous[0].x;
    const y = original.y - previous[0].y;
    return { x: next[0].x + x * cos - y * sin, y: next[0].y + x * sin + y * cos };
  });
}

function saveBodyArtwork(doc: Doc, form: Stream, bytes: Uint8Array, leader: Array<Path | undefined>): Ref {
  const bodyContent = bytes.slice();
  for (const path of leader) {
    if (path) bodyContent.fill(32, path.start, path.end);
  }
  const body = doc.context.flateStream(bodyContent, {});
  for (const entry of form.dict.keys()) {
    if (['Length', 'Filter', 'DecodeParms', 'Matrix', bodyName].includes(entry.decodeText())) continue;
    const value = form.dict.get(entry);
    if (value) body.dict.set(entry, value);
  }
  return doc.context.register(body);
}

type ResizeBody = (appearance: Ref, originalBounds: PdfRect, outputBounds: PdfRect) => Promise<Ref>;

/** Replace only the proven leader path and place the body independently. */
export async function rewriteNativeCalloutLeader(
  doc: Doc, source: Dict, target: Dict, leader: number[], sourceBody: PdfRect, body: PdfRect,
  lib: Lib, resizeBody?: ResizeBody,
): Promise<boolean> {
  const original = inspect(source, lib);
  if (!original || (!original.line && !resizeBody)) return false;
  const { bytes, bbox, form, line, head, expected, toForm, toPage } = original;
  const next = points(leader);
  if (next.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y))
    || distance(next[0], next[1]) < 0.01) return false;

  const ink = line ? paintPath(line, [...next, ...(line.operators.endsWith('m') ? [next[0]] : [])].map(toForm)) : '';
  const newHead = head ? moveArrowhead(head, expected, next, toPage) : undefined;
  const placement = bodyPlacement(bytes, line, head);
  const oldBody = placement ? originalCalloutBody(form, lib) : null;
  const sourceBounds = oldBody ? array(oldBody.stream.dict, 'BBox', 4, lib) as PdfRect | null : bbox as PdfRect;
  if (!sourceBounds) return false;
  const prior = oldBody && placement ? placement : { x: 0, y: 0, scaleX: 1, scaleY: 1 };
  let bodyRef = oldBody?.ref ?? saveBodyArtwork(doc, form, bytes, [line, head]);
  const lower = toPage({ x: sourceBounds[0] * prior.scaleX + prior.x, y: sourceBounds[1] * prior.scaleY + prior.y });
  const upper = toPage({ x: sourceBounds[2] * prior.scaleX + prior.x, y: sourceBounds[3] * prior.scaleY + prior.y });

  const scaleX = resizeBody ? (body[2] - body[0]) / (sourceBody[2] - sourceBody[0]) : 1;
  const scaleY = resizeBody ? (body[3] - body[1]) / (sourceBody[3] - sourceBody[1]) : 1;
  const bodyBounds: PdfRect = [
    body[0] + (lower.x - sourceBody[0]) * scaleX,
    body[1] + (lower.y - sourceBody[1]) * scaleY,
    body[0] + (upper.x - sourceBody[0]) * scaleX,
    body[1] + (upper.y - sourceBody[1]) * scaleY,
  ];
  const origin = toForm({ x: 0, y: 0 });
  let moved: BodyPlacement;
  if (resizeBody) {
    bodyRef = await resizeBody(bodyRef, sourceBounds, bodyBounds);
    const at = toForm({ x: bodyBounds[0], y: bodyBounds[1] });
    const unit = toForm({ x: bodyBounds[0] + 1, y: bodyBounds[1] + 1 });
    moved = { ...at, scaleX: unit.x - at.x, scaleY: unit.y - at.y };
  } else {
    const delta = toForm({ x: body[0] - sourceBody[0], y: body[1] - sourceBody[1] });
    moved = { ...prior, x: prior.x + delta.x - origin.x, y: prior.y + delta.y - origin.y };
  }

  const margin = 4;
  const painted = [...next, ...(newHead ?? [])];
  const outer: PdfRect = [
    Math.min(body[0], bodyBounds[0], ...painted.map((p) => p.x - margin)),
    Math.min(body[1], bodyBounds[1], ...painted.map((p) => p.y - margin)),
    Math.max(body[2], bodyBounds[2], ...painted.map((p) => p.x + margin)),
    Math.max(body[3], bodyBounds[3], ...painted.map((p) => p.y + margin)),
  ];
  const min = toForm({ x: outer[0], y: outer[1] });
  const max = toForm({ x: outer[2], y: outer[3] });
  const key = lib.PDFName.of;
  const resources = form.dict.lookupMaybe(key('Resources'), lib.PDFDict)?.clone() ?? doc.context.obj({});
  resources.set(key('XObject'), doc.context.obj({ [bodyName]: bodyRef }));
  const matrix = [moved.scaleX, 0, 0, moved.scaleY, moved.x, moved.y].map(format).join(' ');
  const stream = doc.context.flateStream([
    ink, head && newHead ? paintPath(head, newHead.map(toForm)) : '', `q ${matrix} cm /${bodyName} Do Q`,
  ].join('\n'), {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [min.x, min.y, max.x, max.y],
    Resources: resources, [bodyName]: bodyRef,
  });
  target.set(key('Rect'), doc.context.obj(outer));
  target.set(key('RD'), doc.context.obj([body[0] - outer[0], outer[3] - body[3], outer[2] - body[2], body[1] - outer[1]]));
  target.set(key('CL'), doc.context.obj(leader));
  target.set(key('AP'), doc.context.obj({ N: doc.context.register(stream) }));
  return true;
}
