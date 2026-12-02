import { visitOcrInkComponents, type InkBounds } from '../preprocessing/ocrInkComponents';

export interface FieldRead { text: string; confidence: number }
export interface FieldEvidence {
  outcome: 'agreement' | 'different' | 'single' | 'unread' | 'punctuation-review';
  original?: FieldRead;
  cleaned?: FieldRead;
}

/** Agreement is advisory, not verification. Never normalize away a sign,
 * decimal, exponent, or unit-case difference while comparing reads. */
export function compareFieldReads(original?: FieldRead, cleaned?: FieldRead, possibleMissingPoint = false): FieldEvidence {
  if (!original && !cleaned) return { outcome: 'unread' };
  if (!original || !cleaned) return { outcome: possibleMissingPoint ? 'punctuation-review' : 'single', original, cleaned };
  const canonical = (text: string) => text.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (canonical(original.text) !== canonical(cleaned.text)) {
    // A space between a number and a distinct alphabetic unit is formatting,
    // but whitespace inside the value or unit is not erased.
    const simple = (s: string) => canonical(s).match(/^([+−-]?\d+(?:[.,]\d+)?)[ ]*([A-Za-z]{1,6})$/u)?.slice(1);
    const a = simple(original.text), b = simple(cleaned.text);
    if (!a || !b || a[0] !== b[0] || a[1] !== b[1]) return { outcome: 'different', original, cleaned };
  }
  return { outcome: possibleMissingPoint ? 'punctuation-review' : 'agreement', original, cleaned };
}

interface Ink extends InkBounds { size: number }
const height = (box: InkBounds) => box.bottom - box.top;
const width = (box: InkBounds) => box.right - box.left;
const midX = (box: InkBounds) => (box.left + box.right) / 2;
const midY = (box: InkBounds) => (box.top + box.bottom) / 2;

/** Detect possible printed punctuation that both OCR passes missed. This
 * never inserts a dot. Require a small, repeatable baseline component
 * between foreground glyphs in a single compact reading. */
export function hasPossibleMissingPoint(gray: Uint8Array, w: number, h: number): boolean {
  if (w < 12 || h < 8 || w * h > 150_000 || gray.length !== w * h) return false;
  const locations: { x: number; y: number; scale: number }[][] = [];
  for (const threshold of [94, 108, 122, 133]) {
    const mask = gray.map(x => x <= threshold ? 1 : 0);
    const ink: Ink[] = [];
    visitOcrInkComponents(mask, w, h, (bounds, _points, size) => {
      if (size >= 2) ink.push({ ...bounds, size });
    });
    const tall = ink.filter(b => height(b) >= Math.max(5, h * .35) && width(b) >= 3 && width(b) < w * .53);
    const dots: { x: number; y: number; scale: number }[] = [];
    for (const left of tall) {
      const glyph = height(left);
      for (const point of ink) {
        if (point === left || width(point) > glyph * .32 || height(point) > glyph * .29
          || width(point) > height(point) * 3.2 || height(point) > width(point) * 2.2
          || midY(point) < left.top + glyph * .72 || midY(point) > left.bottom + glyph * .15
          || point.left < left.right || point.left - left.right > glyph * .52) continue;
        const right = ink.find(b => b.left >= point.right && b.left - point.right <= glyph * .55
          && height(b) > glyph * .49 && width(b) >= Math.max(3, glyph * .24)
          && Math.abs(left.top - b.top) <= glyph * .22);
        if (right) dots.push({ x: midX(point), y: midY(point), scale: glyph });
      }
    }
    locations.push(dots);
    if (dots.some(a => locations.slice(0, -1).some(group => group.some(b =>
      Math.abs(a.x - b.x) < Math.max(2, a.scale * .14) && Math.abs(a.y - b.y) < Math.max(2, a.scale * .14))))) return true;
  }
  return false;
}
