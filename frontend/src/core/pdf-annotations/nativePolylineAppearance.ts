import { colorCommand, readNumbers, readStroke } from './nativeAnnotationAppearanceStyle';

type PdfLib = typeof import('pdf-lib');
type PDFDict = import('pdf-lib').PDFDict;
type PDFDocument = import('pdf-lib').PDFDocument;

type Point = [x: number, y: number];
type Bounds = [left: number, bottom: number, right: number, top: number];

interface LineEnding {
  path: string;
  closed?: boolean;
}

// ISO 32000-1 line endings in stroke-width units, with +x pointing into
// the path from either endpoint. Only closed marks use the interior color.
const LINE_ENDINGS = new Map<string, LineEnding>([
  ['OpenArrow', { path: '7 -3.5 m 0 0 l 7 3.5 l' }],
  ['ClosedArrow', { path: '0 0 m 7 -3.5 l 7 3.5 l\nh', closed: true }],
  ['ROpenArrow', { path: '-7 -3.5 m 0 0 l -7 3.5 l' }],
  ['RClosedArrow', { path: '0 0 m -7 -3.5 l -7 3.5 l\nh', closed: true }],
  ['Square', { path: '-2.5 -2.5 m 2.5 -2.5 l 2.5 2.5 l -2.5 2.5 l\nh', closed: true }],
  ['Diamond', { path: '3 0 m 0 3 l -3 0 l 0 -3 l\nh', closed: true }],
  ['Circle', { path: [
    '3 0 m',
    '3 1.656854 1.656854 3 0 3 c',
    '-1.656854 3 -3 1.656854 -3 0 c',
    '-3 -1.656854 -1.656854 -3 0 -3 c',
    '1.656854 -3 3 -1.656854 3 0 c',
    'h',
  ].join('\n'), closed: true }],
  ['Butt', { path: '0 -3 m 0 3 l' }],
  ['Slash', { path: '-1.5 -2.6 m 1.5 2.6 l' }],
]);

function readLineEndings(annotation: PDFDict, lib: PdfLib): (LineEnding | undefined)[] {
  const names = annotation.lookupMaybe(lib.PDFName.of('LE'), lib.PDFArray);
  if (!names) return [];
  if (names.size() !== 2) throw new Error('invalid /LE');
  return [0, 1].map((index) => {
    const name = names.lookup(index, lib.PDFName).decodeText();
    if (name === 'None') return undefined;
    const ending = LINE_ENDINGS.get(name);
    if (!ending) throw new Error('unsupported /LE line ending /' + name);
    return ending;
  });
}

/** Build a normal appearance for a viewer-drawn /PolyLine in page user space. */
export function buildNativePolylineAppearance(
  doc: PDFDocument,
  annotation: PDFDict,
  rect: readonly number[],
  lib: PdfLib,
  shape: 'PolyLine' | 'Line' = 'PolyLine',
) {
  if (shape === 'Line' && ['LL','LLE','LLO','Cap','CP','CO','Measure','IT','OC'].some(key => annotation.has(lib.PDFName.of(key)))) {
    // A simple line generator must not erase measurement captions, leader
    // offsets or optional-content semantics.
    const intent = annotation.lookupMaybe(lib.PDFName.of('IT'),lib.PDFName)?.decodeText();
    if (['LL','LLE','LLO','Cap','CP','CO','Measure','OC'].some(key=>annotation.has(lib.PDFName.of(key)))
      || (intent && intent !== 'LineArrow')) throw Error('unsupported native line leader, caption or measurement');
  }
  const geometryKey = shape === 'Line' ? 'L' : 'Vertices';
  const vertices = annotation.lookupMaybe(lib.PDFName.of(geometryKey), lib.PDFArray);
  if (!vertices || vertices.size() < 4 || vertices.size() % 2 !== 0 || (shape==='Line' && vertices.size()!==4)) throw new Error('invalid /'+geometryKey);
  const coordinates = readNumbers(vertices, geometryKey, lib);
  const points: Point[] = [];
  for (let index = 0; index < coordinates.length; index += 2) {
    const x = coordinates[index];
    const y = coordinates[index + 1];
    const previous = points[points.length - 1];
    if (!previous || previous[0] !== x || previous[1] !== y) points.push([x, y]);
  }
  if (points.length < 2) throw new Error('zero-length /Vertices path');

  const { width, dash } = readStroke(annotation, lib);
  const stroke = colorCommand(annotation, 'C', lib);
  const fill = colorCommand(annotation, 'IC', lib);
  const endings = readLineEndings(annotation, lib);
  const margin = Math.max(0.001, width * (endings.some(Boolean) ? 9 : 0.5));
  const bounds: Bounds = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]),
    Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])];
  for (const [x, y] of points) {
    bounds[0] = Math.min(bounds[0], x - margin);
    bounds[1] = Math.min(bounds[1], y - margin);
    bounds[2] = Math.max(bounds[2], x + margin);
    bounds[3] = Math.max(bounds[3], y + margin);
  }
  if (!Number.isFinite(bounds[2] - bounds[0]) || !Number.isFinite(bounds[3] - bounds[1])) {
    throw new Error('invalid /Vertices bounds');
  }

  const f = lib.numberToString;
  const commands = ['q'];
  if (width > 0) {
    if (stroke) {
      commands.push(stroke, f(width) + ' w', '1 J', '1 j');
      if (dash.length) commands.push('[' + dash.map(f).join(' ') + '] 0 d');
      points.forEach(([x, y], index) => commands.push(f(x) + ' ' + f(y) + (index === 0 ? ' m' : ' l')));
      commands.push('S');
    }
    if (fill) commands.push(fill);
    if (dash.length) commands.push('[] 0 d');
    for (const [index, ending] of endings.entries()) {
      if (!ending || (!stroke && !(fill && ending.closed))) continue;
      const [x, y] = index === 0 ? points[0] : points[points.length - 1];
      const [neighborX, neighborY] = index === 0 ? points[1] : points[points.length - 2];
      const length = Math.hypot(neighborX - x, neighborY - y);
      const dx = (neighborX - x) / length * width;
      const dy = (neighborY - y) / length * width;
      const operator = ending.closed && fill ? (stroke ? 'B' : 'f') : 'S';
      commands.push('q', [dx, dy, -dy, dx, x, y].map(f).join(' ') + ' cm', '1 w', ending.path, operator, 'Q');
    }
  }
  commands.push('Q');

  return {
    bounds,
    stream: doc.context.flateStream(commands.join('\n') + '\n', {
      Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: bounds, Resources: {},
    }),
  };
}
