import { visitOcrInkComponents, type InkBounds } from '../preprocessing/ocrInkComponents';

export type FormulaInk = InkBounds & { size: number };
export interface FormulaLayout {
  numerator: FormulaInk[];
  denominator: FormulaInk[];
  leftOperand?: FormulaInk;
  radical: boolean;
}

const w = (b: InkBounds) => b.right - b.left;
const h = (b: InkBounds) => b.bottom - b.top;
const x = (b: InkBounds) => (b.left + b.right) / 2;

export function formulaInkMask(pixels: Uint8ClampedArray): Uint8Array {
  const gray = new Uint8Array(pixels.length / 4);
  const counts = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < gray.length; i += 1) {
    const j = i * 4;
    const intensity = Math.round((pixels[j] * 299 + pixels[j + 1] * 587 + pixels[j + 2] * 114) / 1000);
    const color = Math.round(255 - (255 - intensity) * pixels[j + 3] / 255);
    gray[i] = color;
    counts[color] += 1;
    sum += color;
  }
  let count = 0, partial = 0, best = 0, threshold = 0;
  for (let i = 0; i < 245; i += 1) {
    count += counts[i];
    partial += i * counts[i];
    const other = gray.length - count;
    if (!count || !other) continue;
    const between = count * other * (partial / count - (sum - partial) / other) ** 2;
    if (between > best) { best = between; threshold = i; }
  }
  if (!best || threshold > 222) return new Uint8Array(gray.length);
  return Uint8Array.from(gray, (color) => Number(color <= threshold));
}

export function planFormulaFraction(mask: Uint8Array, width: number, height: number): FormulaLayout | undefined {
  if (width < 10 || height < 10 || mask.length !== width * height || mask.length > 640_000) return;
  const pieces: FormulaInk[] = [];
  visitOcrInkComponents(mask.slice(), width, height, (b, _indices, size) => {
    if (size >= Math.max(6, mask.length * .00012) && (w(b) >= 2 || h(b) >= 3)) pieces.push({ ...b, size });
  });
  if (pieces.length < 3 || pieces.length > 27) return;
  // A touching crop edge makes the structure incomplete.
  if (pieces.some((b) => b.left === 0 || b.top === 0 || b.right === width || b.bottom === height)) return;
  const proposals: FormulaLayout[] = [];
  for (const bar of pieces) {
    if (w(bar) < 14 || w(bar) / h(bar) < 5.8 || h(bar) > height * .15) continue;
    const tolerance = w(bar) * .08;
    const members = pieces.filter((b) => b !== bar && x(b) >= bar.left - tolerance && x(b) <= bar.right + tolerance
      && w(b) <= w(bar) * .92 && h(b) >= Math.max(3, h(bar) * 1.6));
    const numerator = members.filter((b) => b.bottom <= bar.top + h(bar) * .5);
    const denominator = members.filter((b) => b.top >= bar.bottom - h(bar) * .5);
    if (!numerator.length || !denominator.length || numerator.length > 10 || denominator.length > 10) continue;
    const centerLine = (s: FormulaInk[]) => (Math.min(...s.map((b) => b.left)) + Math.max(...s.map((b) => b.right))) / 2;
    if (Math.abs(centerLine(numerator) - x(bar)) > w(bar) * .26 || Math.abs(centerLine(denominator) - x(bar)) > w(bar) * .26) continue;
    const top = Math.min(...numerator.map((b) => b.top));
    const bottom = Math.max(...denominator.map((b) => b.bottom));
    const remaining = pieces.filter((b) => b !== bar && !numerator.includes(b) && !denominator.includes(b));
    const roots = remaining.filter((b) =>
      b.left < bar.left - w(bar) * .12 && b.right >= bar.right - w(bar) * .16
      && b.top < top && b.bottom >= bottom - h(b) * .14
      && looksLikeRadical(mask, width, b, bar));
    if (roots.length > 1) continue;
    const left = remaining.filter((b) => !roots.includes(b)).sort((a, b) => a.left - b.left);
    let leftOperand: FormulaInk | undefined;
    if (left.length) {
      if (left.length !== 3) continue;
      const [head, a, b] = left;
      const [up, down] = [a, b].sort((i,j) => i.top - j.top);
      if (head.right >= up.left || head.right >= down.left || Math.max(up.right, down.right) >= (roots[0]?.left ?? bar.left)) continue;
      if (w(up) / h(up) < 2.4 || w(down) / h(down) < 2.4
        || Math.abs(x(up) - x(down)) > Math.max(w(up),w(down)) * .23
        || Math.abs(up.top - down.top) > h(head) * .65
        || Math.abs(w(up) - w(down)) > Math.max(w(up), w(down)) * .36) continue;
      leftOperand = head;
    }
    proposals.push({
      numerator: numerator.sort((a,b) => a.left - b.left),
      denominator: denominator.sort((a,b) => a.left - b.left),
      radical: roots.length === 1,
      ...(leftOperand ? { leftOperand } : {}),
    });
  }
  return proposals.length === 1 ? proposals[0] : undefined;
}

function looksLikeRadical(mask: Uint8Array, width: number, b: FormulaInk, bar: FormulaInk): boolean {
  // The rightward roof and long descending left stroke are separate geometric
  // evidence. A large box around arbitrary text is not a radical.
  let roof = 0, stem = 0;
  const start = Math.max(bar.left, b.left + Math.floor(w(b) * .35));
  for (let col = start; col < b.right; col += 1) {
    for (let y = b.top; y < b.top + h(b) * .26; y += 1) {
      if (mask[y * width + col]) { roof += 1; break; }
    }
  }
  for (let row = b.top + Math.floor(h(b) * .24); row < b.bottom - h(b) * .12; row += 1) {
    for (let k = b.left; k < Math.min(bar.left, b.left + w(b) * .42); k += 1) {
      if (mask[row * width + k]) { stem += 1; break; }
    }
  }
  return roof >= (b.right - start) * .78 && stem >= h(b) * .48;
}

export function encodeFormulaStrip(glyphs: FormulaInk[], text: string): string | undefined {
  const compact = text.replace(/\s/g, '');
  // A glyph count mismatch means touching/missed symbols or noise. Do not
  // infer identities of missing glyphs from a familiar equation.
  if (!/^[A-Za-z0-9]+$/.test(compact) || compact.length !== glyphs.length) return;
  const maxHeight = Math.max(...glyphs.map(h));
  const main = glyphs.filter((g) => h(g) >= maxHeight * .73);
  if (!main.length) return;
  const baseline = Math.max(...main.map((g) => g.bottom));
  const top = Math.min(...main.map((g) => g.top));
  let encoded = '';
  for (const [i, g] of glyphs.entries()) {
    const token = compact[i];
    if (h(g) >= maxHeight * .73) {
      encoded += token;
      continue;
    }
    if (!encoded || !/[a-z0-9]$/i.test(encoded) || !/^[0-9]$/.test(token)) return;
    const above = g.bottom <= baseline - maxHeight * .28;
    const below = g.top >= top + maxHeight * .32 && g.bottom >= baseline + maxHeight * .10;
    if (above === below) return;
    encoded += (above ? '^{' : '_{') + token + '}';
  }
  return encoded;
}
