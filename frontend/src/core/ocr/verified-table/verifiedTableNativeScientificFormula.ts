export interface NativeFormulaGlyph {
  text: string;
  x: number;
  width?: number;
  /** Text baseline in visual top-down coordinates. */
  baseline: number;
  fontHeight: number;
}

interface FormulaCharacter {
  text: string;
  glyph: NativeFormulaGlyph;
}

const MANTISSA_AND_EXPONENT = /^([+−-]?[0-9]+\.[0-9]+(?:\([0-9]+\))?)([×·⋅])10(.+)$/u;
const PRINTED_MANTISSA = /^[+−-]?\s*(?:[0-9]+|[0-9]{1,3}(?:\s+[0-9]{3})+)\.(?:[0-9]+|[0-9]{3}(?:\s+[0-9]{3})*\s+[0-9]{1,3})(?:\s*\([0-9]+\))?$/u;
const ELEVATED_INTEGER = /^[+−-]?[0-9]+$/u;
const SUPERSCRIPT_INTEGER = /^[⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+$/u;
const SUPERSCRIPT_DIGITS = '⁰¹²³⁴⁵⁶⁷⁸⁹';

function normalizeSigns(text: string): string {
  return text.replaceAll('−', '-');
}

function readExponent(
  characters: FormulaCharacter[],
  text: string,
  base: NativeFormulaGlyph,
): string | undefined {
  const explicit = SUPERSCRIPT_INTEGER.test(text);
  if (!explicit && !ELEVATED_INTEGER.test(text)) return;

  const row = characters[0].glyph.baseline;
  const rowTolerance = base.fontHeight * 0.18;
  const lowestRise = explicit ? -rowTolerance : base.fontHeight * 0.28;
  if (characters.some(({ glyph }) => {
    const rise = base.baseline - glyph.baseline;
    return rise < lowestRise || rise > base.fontHeight || glyph.fontHeight > base.fontHeight * 1.15
      || Math.abs(glyph.baseline - row) > rowTolerance;
  })) return;

  if (!explicit) return normalizeSigns(text);
  return Array.from(text, token => {
    if (token === '⁺') return '+';
    if (token === '⁻') return '-';
    return String(SUPERSCRIPT_DIGITS.indexOf(token));
  }).join('');
}

/** Draft only a source-explicit decimal mantissa times an independently evident power of ten. */
export function draftNativeScientificFormula(items: readonly NativeFormulaGlyph[]): string | undefined {
  if (items.length === 0 || items.length > 64 || items.some(item => item.text.length > 128)) return;

  const runs = items
    .map(glyph => ({ glyph, chars: Array.from(glyph.text.replace(/\s+/gu, '')) }))
    .filter(run => run.chars.length > 0)
    .sort((left, right) => left.glyph.x - right.glyph.x);
  if (runs.some(({ glyph }, index) => {
    if (![glyph.x, glyph.baseline, glyph.fontHeight].every(Number.isFinite) || glyph.fontHeight <= 0) return true;
    if (index === 0) return false;

    const previous = runs[index - 1];
    const advance = glyph.x - previous.glyph.x;
    // Do not join unrelated numeric runs across an unaccounted visual gap.
    const prior = previous.glyph;
    if (prior.width !== undefined && Math.abs(prior.baseline - glyph.baseline) <= prior.fontHeight * .18
      && /[0-9.]$/u.test(prior.text) && /^[0-9.]/u.test(glyph.text)
      && glyph.x - (prior.x + prior.width) > prior.fontHeight * .30) return true;
    // The per-character advance bound rejects repeated positions and distant
    // fragments when a caller supplies only anchors and font sizes.
    return advance <= 0 || advance > (previous.chars.length + 1.5) * previous.glyph.fontHeight;
  })) return;

  const printed = runs.map(run => run.glyph.text).join('');
  const mantissaInk = printed.split(/[×·⋅]/u, 1)[0].trim();
  if (!PRINTED_MANTISSA.test(mantissaInk)) return;
  const characters = runs.flatMap(({ glyph, chars }) => chars.map(text => ({ glyph, text })));
  const source = characters.map(character => character.text).join('');
  const parts = MANTISSA_AND_EXPONENT.exec(source);
  if (!parts) return;

  const [, mantissa, operator, exponentText] = parts;
  const baselineLength = mantissa.length + operator.length + 2;
  const base = characters[baselineLength - 1].glyph;
  const baseline = characters.slice(0, baselineLength);
  if (baseline.some(({ glyph }) => Math.abs(glyph.baseline - base.baseline) > base.fontHeight * 0.22)) return;

  const exponent = readExponent(characters.slice(baselineLength), exponentText, base);
  if (exponent === undefined) return;
  const multiplication = operator === '×' ? '\\times' : '\\cdot';
  return normalizeSigns(mantissa) + ' ' + multiplication + ' 10^{' + exponent + '}';
}
