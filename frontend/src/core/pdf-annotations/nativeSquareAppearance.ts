import { colorCommand, readNumbers, readStroke } from './nativeAnnotationAppearanceStyle';

type PdfLib = typeof import('pdf-lib');
type PDFDict = import('pdf-lib').PDFDict;
type PDFDocument = import('pdf-lib').PDFDocument;

/** Reconstruct a plain Square from native geometry, never from an editor overlay.
 * A zero-width unfilled review rectangle (e.g. a popup hotspot) has no ink.
 */
export function buildNativeSquareAppearance(
  doc: PDFDocument, annotation: PDFDict, rect: readonly number[], lib: PdfLib, shape: 'Square' | 'Circle' = 'Square',
) {
  const { width, dash } = readStroke(annotation, lib);
  const stroke = width > 0 ? colorCommand(annotation, 'C', lib) : null;
  const fill = colorCommand(annotation, 'IC', lib);
  const alpha = annotation.lookupMaybe(lib.PDFName.of('CA'), lib.PDFNumber)?.asNumber() ?? 1;
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) throw new Error('invalid /CA');

  const effect = annotation.lookupMaybe(lib.PDFName.of('BE'), lib.PDFDict);
  const style = effect?.lookupMaybe(lib.PDFName.of('S'), lib.PDFName)?.decodeText() ?? 'S';
  if (style !== 'S') throw new Error('unsupported /BE border effect /' + style);
  if (!stroke && !fill) return null;
  if (annotation.has(lib.PDFName.of('OC'))) {
    throw new Error('cannot reconstruct visible artwork with optional content /OC');
  }

  if (!annotation.has(lib.PDFName.of('BS'))) {
    const legacyBorder = annotation.lookupMaybe(lib.PDFName.of('Border'), lib.PDFArray);
    if (legacyBorder && readNumbersInCornerPair(legacyBorder, lib)) {
      throw new Error('unsupported rounded /Border corners');
    }
  }
  const bounds = [
    Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]),
    Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3]),
  ];
  const differences = annotation.lookupMaybe(lib.PDFName.of('RD'), lib.PDFArray);
  const insets = differences ? readNumbers(differences, 'RD', lib) : [0, 0, 0, 0];
  if (insets.length !== 4 || insets.some((value) => value < 0)) throw new Error('invalid /RD');

  const halfStroke = stroke ? width / 2 : 0;
  const [left, top, right, bottom] = insets;
  const x = bounds[0] + left + halfStroke;
  const y = bounds[1] + bottom + halfStroke;
  const w = bounds[2] - right - halfStroke - x;
  const h = bounds[3] - top - halfStroke - y;
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
    throw new Error('invalid /Rect or /RD for border width');
  }
  const commands = ['q'];
  const f = lib.numberToString;
  if (stroke) commands.push(stroke, f(width) + ' w', '0 J', '0 j', '10 M', '[' + dash.map(f).join(' ') + '] 0 d');
  if (fill) commands.push(fill);
  if (shape === 'Square') commands.push([x, y, w, h].map(f).join(' ') + ' re');
  else {
    // Same native /RD and stroke insets as Square; use the standard cubic
    // approximation of an ellipse in page user space.
    const rx=w/2,ry=h/2,cx=x+rx,cy=y+ry,k=0.5522847498307936;
    commands.push(
      [cx+rx,cy].map(f).join(' ')+' m',
      [cx+rx,cy+k*ry,cx+k*rx,cy+ry,cx,cy+ry].map(f).join(' ')+' c',
      [cx-k*rx,cy+ry,cx-rx,cy+k*ry,cx-rx,cy].map(f).join(' ')+' c',
      [cx-rx,cy-k*ry,cx-k*rx,cy-ry,cx,cy-ry].map(f).join(' ')+' c',
      [cx+k*rx,cy-ry,cx+rx,cy-k*ry,cx+rx,cy].map(f).join(' ')+' c','h',
    );
  }
  commands.push(stroke ? (fill ? 'B' : 'S') : 'f', 'Q');
  return {
    bounds,
    stream: doc.context.flateStream(commands.join('\n') + '\n', {
      Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: bounds, Resources: {},
    }),
  };
}

function readNumbersInCornerPair(border: import('pdf-lib').PDFArray, lib: PdfLib): boolean {
  return [0, 1].some((index) => border.lookup(index, lib.PDFNumber).asNumber() !== 0);
}
