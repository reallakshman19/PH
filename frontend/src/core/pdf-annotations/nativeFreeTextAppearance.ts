import { FREE_TEXT_FONTS, freeTextFace, isEmbeddedEditorFont, type FreeTextFace } from '@/core/annotations/freeTextTypography';
import { normalizeCalloutTextRuns } from '@/core/annotations/calloutTextRuns';
import { editorPdfFontName, embedEditorPdfFont } from '@/core/pdf-fonts/editorPdfFont';
import type { PdfAnnotation } from '@/core/annotations/types';
import { computeCalloutPath } from '@/core/annotations/callout-geometry';
import { viewPointToPdf, type MarkupSpace } from './markupGeometry';
import { calloutBodyRect } from './freeTextGeometry';
import { makeTextlessUnderlay } from './nativeAppearanceUnderlay';
import { computeFileHash } from '@/core/document/fileHash';

type PDFDict = import('pdf-lib').PDFDict;
type PDFDocument = import('pdf-lib').PDFDocument;
type PDFFont = import('pdf-lib').PDFFont;
type PDFRef = import('pdf-lib').PDFRef;
type Lib = typeof import('pdf-lib');
type Color = { r: number; g: number; b: number };
type Align = 'left' | 'center' | 'right';
type Face = FreeTextFace;
interface TextStyle { size: number; color: Color; face: Face; bold: boolean; italic: boolean; align: Align }
interface Run { text: string; style: TextStyle }
interface Line { runs: Array<Run & { width: number; font: PDFFont; key: string }>; width: number; minX: number; maxX: number; size: number; align: Align }

// Horizontal FontBBox limits, in thousandths of an em, from the Adobe
// standard-font metrics used by pdf-lib. Advance width alone does not bound
// the painted glyph (notably italic f). These font-wide limits are deliberately
// conservative: a glyph-specific box could use less space, but no such boxes
// are exposed by pdf-lib's standard-font metrics.
const horizontalFontBounds = {
  sans: [[-166, 1000], [-170, 1003], [-170, 1116], [-174, 1114]],
  serif: [[-168, 1000], [-168, 1000], [-169, 1010], [-200, 996]],
  mono: [[-23, 715], [-113, 749], [-27, 849], [-57, 869]],
} as const;

const namedColors: Record<string, Color> = {
  black: { r: 0, g: 0, b: 0 },
  white: { r: 1, g: 1, b: 1 },
  red: { r: 1, g: 0, b: 0 },
  green: { r: 0, g: 0.502, b: 0 },
  blue: { r: 0, g: 0, b: 1 },
  yellow: { r: 1, g: 1, b: 0 },
  cyan: { r: 0, g: 1, b: 1 },
  magenta: { r: 1, g: 0, b: 1 },
  gray: { r: 0.502, g: 0.502, b: 0.502 },
  grey: { r: 0.502, g: 0.502, b: 0.502 },
  orange: { r: 1, g: 0.647, b: 0 },
  purple: { r: 0.502, g: 0, b: 0.502 },
};

function parseColor(value: string): Color {
  const trimmed = value.trim().toLowerCase();
  if (namedColors[trimmed]) return namedColors[trimmed];
  const rgbMatch = /^rgba?\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(trimmed);
  if (rgbMatch) {
    return {
      r: Math.min(255, Math.max(0, parseInt(rgbMatch[1], 10))) / 255,
      g: Math.min(255, Math.max(0, parseInt(rgbMatch[2], 10))) / 255,
      b: Math.min(255, Math.max(0, parseInt(rgbMatch[3], 10))) / 255,
    };
  }
  const hex = trimmed.replace(/^#/, '');
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) {
    throw new Error('Cannot render native rich text: unsupported text color.');
  }
  const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join('') : hex;
  return { r: parseInt(full.slice(0, 2), 16) / 255, g: parseInt(full.slice(2, 4), 16) / 255, b: parseInt(full.slice(4, 6), 16) / 255 };
}

function styled(parent: TextStyle, element: Element): TextStyle {
  const result = { ...parent };
  for (const declaration of (element.getAttribute('style') ?? '').split(';')) {
    if (!declaration.trim()) continue;
    const colon = declaration.indexOf(':');
    if (colon < 0) throw new Error('Cannot render native rich text: invalid style.');
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).trim().toLowerCase();
    switch (property) {
      case 'font-family':
        result.face = freeTextFace(value);
        break;
      case 'font-size': {
        const match = /^(\d+(?:\.\d+)?)(?:pt)?$/.exec(value);
        const size = match ? Number(match[1]) : NaN;
        if (!Number.isFinite(size) || size < 1 || size > 144) throw new Error('Cannot render native rich text: unsupported font size.');
        result.size = size;
        break;
      }
      case 'font-weight':
        if (value === 'normal' || value === '400') result.bold = false;
        else if (value === 'bold' || value === '700') result.bold = true;
        else throw new Error('Cannot render native rich text: unsupported font weight.');
        break;
      case 'font-style':
        if (value === 'normal') result.italic = false;
        else if (value === 'italic' || value === 'oblique') result.italic = true;
        else throw new Error('Cannot render native rich text: unsupported font style.');
        break;
      case 'font-stretch':
        if (value !== 'normal') throw new Error('Cannot render native rich text: unsupported font stretch.');
        break;
      case 'text-align':
        if (value !== 'left' && value !== 'center' && value !== 'right') throw new Error('Cannot render native rich text: unsupported alignment.');
        result.align = value;
        break;
      case 'color': result.color = parseColor(value); break;
      default: throw new Error(`Cannot render native rich text: unsupported style ${property}.`);
    }
  }
  return result;
}

function richParagraphs(xml: string, fallback: TextStyle): Run[][] {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.getElementsByTagName('parsererror').length) throw new Error('Cannot render native rich text: invalid XHTML.');
  const body = document.documentElement.localName === 'body'
    ? document.documentElement : document.getElementsByTagNameNS('*', 'body')[0];
  if (!body) throw new Error('Cannot render native rich text: missing body.');
  const bodyStyle = styled(fallback, body);
  const paragraphs: Run[][] = [];
  const collect = (node: Node, inherited: TextStyle, runs: Run[]): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent) runs.push({ text: node.textContent, style: inherited });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) throw new Error('Cannot render native rich text: unsupported content.');
    const element = node as Element;
    if (element.localName === 'br' && element.childNodes.length === 0) {
      runs.push({ text: '\n', style: inherited });
      return;
    }
    if (!['p', 'span'].includes(element.localName)) throw new Error('Cannot render native rich text: unsupported structure.');
    const current = styled(inherited, element);
    for (const child of Array.from(element.childNodes)) collect(child, current, runs);
  };
  let inline: Run[] = [];
  let hasInline = false;
  for (const child of Array.from(body.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE && (child as Element).localName === 'p') {
      if (hasInline) paragraphs.push(inline);
      inline = []; hasInline = false;
      const runs: Run[] = [];
      collect(child, bodyStyle, runs);
      paragraphs.push(runs);
    } else {
      collect(child, bodyStyle, inline);
      hasInline = true;
    }
  }
  if (hasInline) paragraphs.push(inline);
  return paragraphs.length ? paragraphs : [[{ text: '', style: bodyStyle }]];
}

function numberArray(dict: PDFDict, key: string, lib: Lib): number[] | null {
  const array = dict.lookupMaybe(lib.PDFName.of(key), lib.PDFArray);
  if (!array) return null;
  const result: number[] = [];
  for (let i = 0; i < array.size(); i += 1) {
    const number = array.lookupMaybe(i, lib.PDFNumber);
    if (!number || !Number.isFinite(number.asNumber())) return null;
    result.push(number.asNumber());
  }
  return result;
}

/** Build an editable FreeText annotation's normal appearance, not page content. */
export async function attachNativeFreeTextAppearance(
  doc: PDFDocument,
  dict: PDFDict,
  annotation: PdfAnnotation,
  rect: [number, number, number, number],
  stroke: Color,
  fill: Color | undefined,
  opacity: number,
  borderWidth: number,
  lib: Lib,
  preserveGraphicsFrom?: PDFDict,
  pageSpace?: MarkupSpace,
): Promise<void> {
  if (annotation.type !== 'textbox' && annotation.type !== 'callout') return;
  if (dict.get(lib.PDFName.of('AP'))) return;
  const [left, bottom, right, top] = rect;
  const width = right - left; const height = top - bottom;
  if (!(width > 0 && height > 0)) throw new Error('Cannot render native text: invalid geometry.');
  const rd = numberArray(dict, 'RD', lib) ?? [0, 0, 0, 0];
  if (rd.length !== 4 || rd.some((n) => n < 0) || rd[0] + rd[2] >= width || rd[1] + rd[3] >= height) {
    throw new Error('Cannot render native text: invalid inner rectangle.');
  }
  const leader = annotation.type === 'callout' ? numberArray(dict, 'CL', lib) : null;
  const localLeader = leader?.map((value, index) => value - (index % 2 === 0 ? left : bottom)) ?? null;
  const body = calloutBodyRect([0, 0, width, height], rd, localLeader);
  if (!body) throw new Error('Cannot render native text: invalid text rectangle.');
  if (typeof annotation.data.fontSize === 'number'
    && (!Number.isFinite(annotation.data.fontSize) || annotation.data.fontSize < 1 || annotation.data.fontSize > 144)) {
    throw new Error('Cannot render native text: unsupported font size.');
  }
  const fallback: TextStyle = {
    size: typeof annotation.data.fontSize === 'number' ? annotation.data.fontSize : 12,
    color: annotation.data.textColor ? parseColor(annotation.data.textColor) : { r: 0, g: 0, b: 0 },
    face: freeTextFace(annotation.data.fontFamily), bold: annotation.data.fontWeight === 'bold', italic: annotation.data.fontStyle === 'italic',
    align: annotation.data.textAlign ?? 'left',
  };
  const rc = dict.lookup(lib.PDFName.of('RC'));
  const rich = rc instanceof lib.PDFString || rc instanceof lib.PDFHexString ? rc.decodeText() : null;
  const calloutRuns = !rc && annotation.type === 'callout' && !annotation.data.nativeInterop?.richText
    && !annotation.data.nativeAppearanceImported
    ? normalizeCalloutTextRuns(annotation.data.calloutTextRuns, annotation.data.text ?? '') : undefined;
  const paragraphs = rich ? richParagraphs(rich, fallback)
    : calloutRuns ? [calloutRuns.map((run) => ({
      text: run.text, style: { ...fallback, face: run.face ?? fallback.face, size: run.fontSize ?? fallback.size },
    }))]
      : (annotation.data.text ?? '').replace(/\r\n?/g, '\n').split('\n').map((text) => [{ text, style: fallback }]);

  const padding = 2;
  const orientation = ((360 - (annotation.data.nativeOrientationAdjustment ?? 0)) % 360 + 360) % 360;
  if (![0, 90, 180, 270].includes(orientation)) throw new Error('Cannot render native text: unsupported copied-page orientation.');
  const bodyWidth = body[2] - body[0]; const bodyHeight = body[3] - body[1];
  const layoutWidth = orientation % 180 ? bodyHeight : bodyWidth;
  const layoutHeight = orientation % 180 ? bodyWidth : bodyHeight;
  const x0 = padding; const x1 = layoutWidth - padding;
  const topY = layoutHeight - padding; const bottomY = padding;
  if (!(x1 > x0 && topY > bottomY)) throw new Error('Cannot render native text: text box is too small.');
  const usedFonts = new Map<string, PDFFont>();
  const prepared = await Promise.all(paragraphs.map((paragraph) => Promise.all(paragraph.map(async (run) => {
      const { face, bold, italic } = run.style;
      const key = editorPdfFontName(face, bold, italic);
      const { font, outline } = await embedEditorPdfFont(doc, face, bold, italic);
      usedFonts.set(key, font);
      return { ...run, font, outline, key };
  }))));
  const glyphMetrics = new Map<string, { advance: number; inkMin: number; inkMax: number }>();
  const layout = (factor: number): Line[] | null => {
    const result: Line[] = [];
    for (const paragraph of prepared) {
      let line: Line = { runs: [], width: 0, minX: 0, maxX: 0, size: 0, align: paragraph[0]?.style.align ?? fallback.align };
      const pushLine = () => {
        if (line.size === 0) line.size = fallback.size * factor;
        result.push(line);
        line = { runs: [], width: 0, minX: 0, maxX: 0, size: 0, align: line.align };
      };
      for (const run of paragraph) {
        const style = { ...run.style, size: run.style.size * factor };
        for (const character of Array.from(run.text)) {
          if (character === '\r') continue;
          if (character === '\n') { pushLine(); continue; }
          const widthKey = `${run.key}\u0000${character}`;
          let metrics = glyphMetrics.get(widthKey);
          if (!metrics) {
            try {
              const codePoint = character.codePointAt(0)!;
              const hasInk = !/^[\s\u00a0]$/u.test(character);
              if (run.outline && !run.outline.hasGlyphForCodePoint(codePoint)) throw new Error('Missing font glyph');
              let inkMin = 0;
              let inkMax = 0;
              if (hasInk && run.outline) {
                const bounds = run.outline.glyphForCodePoint(codePoint).bbox;
                inkMin = bounds.minX / run.outline.unitsPerEm;
                inkMax = bounds.maxX / run.outline.unitsPerEm;
              } else if (hasInk && !isEmbeddedEditorFont(style.face)) {
                const [min, max] = horizontalFontBounds[style.face][(style.bold ? 1 : 0) + (style.italic ? 2 : 0)];
                inkMin = min / 1000;
                inkMax = max / 1000;
              }
              metrics = { advance: run.font.widthOfTextAtSize(character, 1), inkMin, inkMax };
              glyphMetrics.set(widthKey, metrics);
            } catch {
              throw new Error('Cannot render native text: a character is unsupported by the selected PDF font.');
            }
          }
          const characterWidth = metrics.advance * style.size;
          const inkMin = metrics.inkMin * style.size;
          const inkMax = metrics.inkMax * style.size;
          const extent = () => ({
            min: Math.min(line.minX, line.width + inkMin),
            max: Math.max(line.maxX, line.width + characterWidth, line.width + inkMax),
          });
          let bounds = extent();
          if (bounds.max - bounds.min > x1 - x0 && line.runs.length) { pushLine(); bounds = extent(); }
          if (bounds.max - bounds.min > x1 - x0) return null;
          const last = line.runs[line.runs.length - 1];
          if (last && last.key === run.key && last.style === style) { last.text += character; last.width += characterWidth; }
          else line.runs.push({ text: character, style, width: characterWidth, font: run.font, key: run.key });
          line.width += characterWidth;
          line.minX = bounds.min;
          line.maxX = bounds.max;
          line.size = Math.max(line.size, style.size);
        }
      }
      pushLine();
    }
    return result;
  };
  const lineMetrics = (line: Line) => {
    let ascent = line.size; let descent = 0;
    for (const run of line.runs) {
      const above = run.font.heightAtSize(run.style.size, { descender: false });
      const total = run.font.heightAtSize(run.style.size, { descender: true });
      ascent = Math.max(ascent, above);
      descent = Math.max(descent, total - above);
    }
    return { ascent, descent, gap: line.size * 0.1 };
  };
  const fits = (candidate: Line[] | null) => Boolean(candidate
    && candidate.reduce((heightUsed, line) => {
      const { ascent, descent, gap } = lineMetrics(line);
      return heightUsed + ascent + descent + gap;
    }, 0) <= topY - bottomY + 1e-6);
  let textScale = 1;
  let lines = layout(textScale);
  if (!fits(lines)) {
    const sizes = prepared.flatMap((paragraph) => paragraph.map((run) => run.style.size)).filter((size) => size > 0);
    const smallest = Math.min(fallback.size, ...sizes);
    const minimum = Math.min(1, 4 / smallest);
    let best = layout(minimum);
    if (!fits(best)) {
      best = layout(minimum) ?? layout(1);
      textScale = minimum;
    } else {
      let low = minimum; let high = 1;
      for (let step = 0; step < 16; step += 1) {
        const middle = (low + high) / 2;
        const candidate = layout(middle);
        if (fits(candidate)) { low = middle; best = candidate; } else high = middle;
      }
      textScale = low;
    }
    lines = best;
  }
  if (!lines) lines = layout(1) ?? [];
  const f = (n: number) => String(Number(n.toFixed(5)));
  const rgb = (c: Color) => [c.r, c.g, c.b].map(f).join(' ');
  const commands = ['q'];
  const underlay = preserveGraphicsFrom ? await makeTextlessUnderlay(doc, preserveGraphicsFrom, lib) : null;
  if (underlay) {
    const [a, b, c, d, e, f0] = underlay.matrix;
    const [xMin, yMin, xMax, yMax] = underlay.bbox;
    const corners = [[xMin, yMin], [xMin, yMax], [xMax, yMin], [xMax, yMax]]
      .map(([x, y]) => [a * x + c * y + e, b * x + d * y + f0]);
    const minX = Math.min(...corners.map((point) => point[0]));
    const minY = Math.min(...corners.map((point) => point[1]));
    const maxX = Math.max(...corners.map((point) => point[0]));
    const maxY = Math.max(...corners.map((point) => point[1]));
    if (!(maxX > minX && maxY > minY)) throw new Error('Cannot safely edit native appearance: degenerate form transform.');
    const sx = width / (maxX - minX); const sy = height / (maxY - minY);
    commands.push('q', `${f(sx)} 0 0 ${f(sy)} ${f(-minX * sx)} ${f(-minY * sy)} cm`, '/OriginalGraphics Do', 'Q');
  }
  // The original form already contains its graphics state. Apply the edited
  // annotation opacity only to newly drawn content, not repeatedly to it.
  commands.push('/GS0 gs');
  if (!underlay && fill) {
    commands.push(`${rgb(fill)} rg`, `${f(body[0])} ${f(body[1])} ${f(body[2] - body[0])} ${f(body[3] - body[1])} re f`);
  }
  if (!underlay && borderWidth > 0) {
    commands.push(`${rgb(stroke)} RG`, `${f(borderWidth)} w`, `${f(body[0])} ${f(body[1])} ${f(body[2] - body[0])} ${f(body[3] - body[1])} re S`);
  }
  if (!underlay && annotation.type === 'callout') {
    const shelfStyle = annotation.data.shelfStyle ?? 'underline';
    if (shelfStyle === 'underline') {
      commands.push(
        `${rgb(stroke)} RG`,
        `${f(Math.max(borderWidth, 0.5))} w`,
        `${f(body[0])} ${f(body[1])} m`,
        `${f(body[2])} ${f(body[1])} l`,
        'S',
      );
    } else if (shelfStyle === 'midpoint') {
      const midY = (body[1] + body[3]) / 2;
      const shelfLen = typeof annotation.data.shelfLength === 'number' ? annotation.data.shelfLength : 16;
      commands.push(
        `${rgb(stroke)} RG`,
        `${f(Math.max(borderWidth, 0.5))} w`,
        `${f(body[0] - shelfLen)} ${f(midY)} m`,
        `${f(body[0])} ${f(midY)} l`,
        'S',
      );
    }

    const cl = numberArray(dict, 'CL', lib);
    if (cl && (cl.length === 4 || cl.length === 6)) {
      const points = Array.from({ length: cl.length / 2 }, (_, i) => [cl[i * 2] - left, cl[i * 2 + 1] - bottom]);
      if (points.some(([x, y]) => x < -0.5 || y < -0.5 || x > width + 0.5 || y > height + 0.5)) {
        throw new Error('Cannot render native callout: the leader lies outside its annotation rectangle.');
      }
      commands.push(`${rgb(stroke)} RG`, `${f(Math.max(borderWidth, 0.5))} w`, `${f(points[0][0])} ${f(points[0][1])} m`);
      for (const point of points.slice(1)) commands.push(`${f(point[0])} ${f(point[1])} l`);
      commands.push('S');
      const ending = dict.get(lib.PDFName.of('LE'))?.toString();
      if (ending && ending !== '/None') {
        const [tip, next] = points;
        const dx = next[0] - tip[0];
        const dy = next[1] - tip[1];
        const len = Math.hypot(dx, dy);
        if (len > 1e-4) {
          const angle = Math.atan2(dy, dx);
          const arrowLength = Math.min(10, Math.max(4, width / 8));
          if (ending === '/OpenArrow' || ending === '/ClosedArrow') {
            const a = [tip[0] + arrowLength * Math.cos(angle + Math.PI / 6), tip[1] + arrowLength * Math.sin(angle + Math.PI / 6)];
            const b = [tip[0] + arrowLength * Math.cos(angle - Math.PI / 6), tip[1] + arrowLength * Math.sin(angle - Math.PI / 6)];
            commands.push(`${f(a[0])} ${f(a[1])} m ${f(tip[0])} ${f(tip[1])} l ${f(b[0])} ${f(b[1])} l ${ending === '/ClosedArrow' ? 'h B' : 'S'}`);
          } else if (ending === '/Circle') {
            const r = Math.min(4, Math.max(2, arrowLength / 2.5));
            const k = r * 0.5522847498;
            commands.push(
              `${f(tip[0] + r)} ${f(tip[1])} m`,
              `${f(tip[0] + r)} ${f(tip[1] + k)} ${f(tip[0] + k)} ${f(tip[1] + r)} ${f(tip[0])} ${f(tip[1] + r)} c`,
              `${f(tip[0] - k)} ${f(tip[1] + r)} ${f(tip[0] - r)} ${f(tip[1] + k)} ${f(tip[0] - r)} ${f(tip[1])} c`,
              `${f(tip[0] - r)} ${f(tip[1] - k)} ${f(tip[0] - k)} ${f(tip[1] - r)} ${f(tip[0])} ${f(tip[1] - r)} c`,
              `${f(tip[0] + k)} ${f(tip[1] - r)} ${f(tip[0] + r)} ${f(tip[1] - k)} ${f(tip[0] + r)} ${f(tip[1])} c`,
              'h B',
            );
          } else if (ending === '/Square') {
            const s = Math.min(4, Math.max(2, arrowLength / 2.5));
            commands.push(`${f(tip[0] - s)} ${f(tip[1] - s)} ${f(2 * s)} ${f(2 * s)} re h B`);
          } else if (ending === '/Slash') {
            const s = Math.min(5, Math.max(3, arrowLength / 2));
            commands.push(`${f(tip[0] - s)} ${f(tip[1] - s)} m ${f(tip[0] + s)} ${f(tip[1] + s)} l S`);
          } else if (ending === '/Diamond') {
            const s = Math.min(5, Math.max(3, arrowLength / 2));
            commands.push(`${f(tip[0] - s)} ${f(tip[1])} m ${f(tip[0])} ${f(tip[1] + s)} l ${f(tip[0] + s)} ${f(tip[1])} l ${f(tip[0])} ${f(tip[1] - s)} l h B`);
          } else {
            const a = [tip[0] + arrowLength * Math.cos(angle + Math.PI / 6), tip[1] + arrowLength * Math.sin(angle + Math.PI / 6)];
            const b = [tip[0] + arrowLength * Math.cos(angle - Math.PI / 6), tip[1] + arrowLength * Math.sin(angle - Math.PI / 6)];
            commands.push(`${f(a[0])} ${f(a[1])} m ${f(tip[0])} ${f(tip[1])} l ${f(b[0])} ${f(b[1])} l S`);
          }
        }
      }
      if (Array.isArray(annotation.data.leaders) && annotation.data.leaders.length > 1) {
        for (const branch of annotation.data.leaders.slice(1)) {
          // Branches use editor-space coordinates (crop-relative, y-down).
          // Route in that space first, then transform the entire path.
          // Mixing a PDF body rectangle with view-space points mirrors or
          // displaces secondary branches, particularly on rotated pages.
          const path = computeCalloutPath(branch.anchor, annotation.rect, {
            leaderStyle: branch.leaderStyle ?? 'straight',
            kneePoint: branch.knee,
          });
          const local = (point: { x:number; y:number }) => {
            const p = pageSpace ? viewPointToPdf(point.x, point.y, pageSpace) : point;
            return { x:p.x-left, y:p.y-bottom };
          };
          const branchPath = { points:path.points.map(local), anchorPoint:local(path.anchorPoint) };
          if (branchPath.points.length >= 2) {
            commands.push(`${rgb(stroke)} RG`, `${f(Math.max(borderWidth, 0.5))} w`, `${f(branchPath.points[0].x)} ${f(branchPath.points[0].y)} m`);
            for (const pt of branchPath.points.slice(1)) commands.push(`${f(pt.x)} ${f(pt.y)} l`);
            commands.push('S');
            const tip = branchPath.anchorPoint;
            const next = branchPath.points[branchPath.points.length - 2];
            if (tip && next) {
              const dx = next.x - tip.x;
              const dy = next.y - tip.y;
              const len = Math.hypot(dx, dy);
              if (len > 1e-4) {
                const angle = Math.atan2(dy, dx);
                const arrowLength = Math.min(10, Math.max(4, width / 8));
                const branchEnding = branch.arrowHead ?? 'open';
                if (branchEnding === 'filled') {
                  const a = [tip.x + arrowLength * Math.cos(angle + Math.PI / 6), tip.y + arrowLength * Math.sin(angle + Math.PI / 6)];
                  const b = [tip.x + arrowLength * Math.cos(angle - Math.PI / 6), tip.y + arrowLength * Math.sin(angle - Math.PI / 6)];
                  commands.push(`${f(a[0])} ${f(a[1])} m ${f(tip.x)} ${f(tip.y)} l ${f(b[0])} ${f(b[1])} l h B`);
                } else if (branchEnding === 'circle') {
                  const r = Math.min(4, Math.max(2, arrowLength / 2.5));
                  const k = r * 0.5522847498;
                  commands.push(
                    `${f(tip.x + r)} ${f(tip.y)} m`,
                    `${f(tip.x + r)} ${f(tip.y + k)} ${f(tip.x + k)} ${f(tip.y + r)} ${f(tip.x)} ${f(tip.y + r)} c`,
                    `${f(tip.x - k)} ${f(tip.y + r)} ${f(tip.x - r)} ${f(tip.y + k)} ${f(tip.x - r)} ${f(tip.y)} c`,
                    `${f(tip.x - r)} ${f(tip.y - k)} ${f(tip.x - k)} ${f(tip.y - r)} ${f(tip.x)} ${f(tip.y - r)} c`,
                    `${f(tip.x + k)} ${f(tip.y - r)} ${f(tip.x + r)} ${f(tip.y - k)} ${f(tip.x + r)} ${f(tip.y)} c`,
                    'h B',
                  );
                } else if (branchEnding === 'square') {
                  const s = Math.min(4, Math.max(2, arrowLength / 2.5));
                  commands.push(`${f(tip.x - s)} ${f(tip.y - s)} ${f(2 * s)} ${f(2 * s)} re h B`);
                } else if (branchEnding === 'slash') {
                  const s = Math.min(5, Math.max(3, arrowLength / 2));
                  commands.push(`${f(tip.x - s)} ${f(tip.y - s)} m ${f(tip.x + s)} ${f(tip.y + s)} l S`);
                } else if (branchEnding === 'diamond') {
                  const s = Math.min(5, Math.max(3, arrowLength / 2));
                  commands.push(`${f(tip.x - s)} ${f(tip.y)} m ${f(tip.x)} ${f(tip.y + s)} l ${f(tip.x + s)} ${f(tip.y)} l ${f(tip.x)} ${f(tip.y - s)} l h B`);
                } else if (branchEnding !== 'none') {
                  const a = [tip.x + arrowLength * Math.cos(angle + Math.PI / 6), tip.y + arrowLength * Math.sin(angle + Math.PI / 6)];
                  const b = [tip.x + arrowLength * Math.cos(angle - Math.PI / 6), tip.y + arrowLength * Math.sin(angle - Math.PI / 6)];
                  commands.push(`${f(a[0])} ${f(a[1])} m ${f(tip.x)} ${f(tip.y)} l ${f(b[0])} ${f(b[1])} l S`);
                }
              }
            }
          }
        }
      }
    }
  }
  const fontKeys = [...usedFonts.keys()];
  const resources: Record<string, PDFRef> = {};
  fontKeys.forEach((key, index) => { resources[`F${index}`] = usedFonts.get(key)!.ref; });
  if (isEmbeddedEditorFont(fallback.face)) {
    const { font } = await embedEditorPdfFont(doc, fallback.face, fallback.bold, fallback.italic);
    resources[FREE_TEXT_FONTS[fallback.face].pdf] = font.ref;
  }
  // Clip to the text rectangle as a last defense against faulty renderers;
  // layout reserves conservative glyph bounds before this clip is applied.
  const transform = orientation === 90 ? [0, 1, -1, 0, body[2], body[1]]
    : orientation === 180 ? [-1, 0, 0, -1, body[2], body[3]]
      : orientation === 270 ? [0, -1, 1, 0, body[0], body[3]] : [1, 0, 0, 1, body[0], body[1]];
  commands.push('q', `${f(body[0] + padding)} ${f(body[1] + padding)} ${f(bodyWidth - 2 * padding)} ${f(bodyHeight - 2 * padding)} re W n`, `${transform.map(f).join(' ')} cm`);
  let y = topY;
  for (const line of lines) {
    const { ascent, descent, gap } = lineMetrics(line);
    y -= ascent;
    const paintedWidth = line.maxX - line.minX;
    let x = (line.align === 'center' ? x0 + (x1 - x0 - paintedWidth) / 2
      : line.align === 'right' ? x1 - paintedWidth : x0) - line.minX;
    for (const run of line.runs) {
      const name = `F${fontKeys.indexOf(run.key)}`;
      commands.push('BT', `/${name} ${f(run.style.size)} Tf`, `${rgb(run.style.color)} rg`, `1 0 0 1 ${f(x)} ${f(y)} Tm`, `${run.font.encodeText(run.text)} Tj`, 'ET');
      x += run.width;
    }
    y -= descent + gap;
  }
  commands.push('Q', 'Q');
  const gs = doc.context.register(doc.context.obj({ Type: 'ExtGState', ca: opacity, CA: opacity }));
  const content = `${commands.join('\n')}\n`;
  const appearanceHash = underlay ? await computeFileHash(new TextEncoder().encode(content)) : null;
  const stream = doc.context.flateStream(content, {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, width, height],
    Matrix: [1, 0, 0, 1, 0, 0], Resources: {
      Font: resources, ExtGState: { GS0: gs },
      ...(underlay ? { XObject: { OriginalGraphics: underlay.ref } } : {}),
    },
    ...(underlay && appearanceHash ? { PDFHubTextUnderlay: underlay.ref, PDFHubAppearanceSHA256: lib.PDFString.of(appearanceHash) } : {}),
    PDFHubTextFitScale: Number(textScale.toFixed(6)),
  });
  dict.set(lib.PDFName.of('AP'), doc.context.obj({ N: doc.context.register(stream) }));
}
