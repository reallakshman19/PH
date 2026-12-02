import type { PdfRect } from '../../writer-v2/types';
import { projectRectWithAffineTransform } from '../ocrViewportGeometry';
import type { OcrAffineTransform, OcrBlock, OcrLine, OcrWord } from '../types';

const RELATION = /[=≈≠≤≥∝<>]/u;
const MATH_WORDS = /\b(?:sqrt|frac|sin|cos|tan|log|lim|ln|exp)\b/giu;
const PROSE = /[\p{L}]{4,}/u;
const SIMPLE_TERM = /^[\p{L}\p{N}.()[\]{}_^+\-−–\s⁺⁻₊₋]+$/u;
const SUPERSCRIPT_DIGITS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const SUBSCRIPT_DIGITS = '₀₁₂₃₄₅₆₇₈₉';
const SCRIPTED_PRODUCT = /^(?:\p{L}[⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+\s*){2,}$/u;

function unionBox(boxes: readonly PdfRect[]): PdfRect {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x, y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
}

function isMathLine(text: string): boolean {
  const compact = text.trim();
  if (!compact || compact.length > 120 || PROSE.test(compact.replace(MATH_WORDS, ''))) return false;
  if (RELATION.test(compact)) {
    const parts = compact.split(RELATION);
    return parts.every((part) => /[\p{L}\p{N}]/u.test(part));
  }
  return SCRIPTED_PRODUCT.test(compact)
    || (/[∫∑√∂]/u.test(compact) && /[\p{L}\p{N}]/u.test(compact));
}

function encodeScript(value: string, digits: string): string {
  return [...value].map((character) => {
    if (character === '⁻' || character === '₋') return '-';
    if (character === '⁺' || character === '₊') return '+';
    return String(digits.indexOf(character));
  }).join('');
}

function encodeTokens(text: string): string {
  return text
    .replace(/[⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/gu, (digits) => '^{' + encodeScript(digits, SUPERSCRIPT_DIGITS) + '}')
    .replace(/[₊₋]?[₀₁₂₃₄₅₆₇₈₉]+/gu, (digits) => '_{' + encodeScript(digits, SUBSCRIPT_DIGITS) + '}')
    .replace(/[−–]/gu, '-')
    .replace(/×/gu, '\\times ')
    .replace(/±/gu, '\\pm ')
    .replace(/≈/gu, '\\approx ')
    .replace(/≠/gu, '\\neq ')
    .replace(/≤/gu, '\\leq ')
    .replace(/≥/gu, '\\geq ')
    .replace(/∝/gu, '\\propto ')
    .replace(/\b(sin|cos|tan|log|ln|exp)\b/gu, '\\$1 ');
}

function hasBalancedMathGroups(text: string, requireExplicitFractionScope = false): boolean {
  const delimiters: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const opens: string[] = [];
  for (const [index, token] of [...text].entries()) {
    if ('([{'.includes(token)) {
      opens.push(token);
    } else if (delimiters[token]) {
      if (opens.pop() !== delimiters[token]) return false;
    } else if (requireExplicitFractionScope && !opens.length
      && (/\s/u.test(token) || (index > 0 && /[+\-−–]/u.test(token)))) {
      return false;
    }
  }
  return opens.length === 0;
}

function hasExplicitFractionScope(term: string): boolean {
  return SIMPLE_TERM.test(term) && /[\p{L}\p{N}]/u.test(term) && hasBalancedMathGroups(term, true);
}

function equationDraft(text: string): string | undefined {
  if (/[∫∑∂?]|\.{3}|\\/u.test(text)) return undefined;
  let cleaned = text.trim();
  const isolatedRadical = /^√\s*(\p{L}|\d+(?:\.\d+)?)$/u.test(cleaned);
  if (!RELATION.test(cleaned) && !SCRIPTED_PRODUCT.test(cleaned) && !isolatedRadical) return undefined;
  if (!hasBalancedMathGroups(cleaned)) return undefined;
  if (cleaned.includes('√')) {
    // A clipped OCR token gives no evidence about a long radical's extent.
    cleaned = cleaned.replace(/√\s*(\p{L}|\d+(?:\.\d+)?)(?=\s*$)/u, '\\sqrt{$1}');
    if (cleaned.includes('√')) return undefined;
  }
  const relationIndex = cleaned.search(RELATION);
  const rhs = cleaned.slice(relationIndex + 1).trim();
  if (rhs.includes('/')) {
    const sides = rhs.split('/').map((part) => part.trim());
    if (sides.length !== 2 || !sides.every(hasExplicitFractionScope)) return undefined;
    return `${encodeTokens(cleaned.slice(0, relationIndex + 1))}\\frac{${encodeTokens(sides[0])}}{${encodeTokens(sides[1])}}`;
  }
  return /^[\p{L}\p{N}\s.=+\-−–×±≈≠≤≥∝<>()[\]{}_^\\⁺⁻₊₋]+$/u.test(cleaned) ? encodeTokens(cleaned) : undefined;
}

function makeBlock(pageIndex: number, lines: OcrLine[], text: string, latex?: string): OcrBlock {
  const bbox = unionBox(lines.map((line) => line.bbox));
  return {
    id: `ocr-equation-${pageIndex}-${lines[0].id}`, type: 'equation', pageIndex, bbox, rect: bbox,
    text, source: 'ocr-equation-candidate', lineIds: lines.map(({ id }) => id),
    wordIds: [...new Set(lines.flatMap(({ wordIds }) => wordIds))],
    confidence: Math.min(...lines.map(({ confidence }) => confidence)),
    latexVerified: false, verificationStatus: latex ? 'draft' : 'unverified', ...(latex ? { latex } : {}),
  };
}

export function detectOcrEquationCandidates(input: {
  pageIndex: number;
  lines: readonly OcrLine[];
  words: readonly OcrWord[];
  tableWordIds: ReadonlySet<string>;
  orientation?: 'top-left' | 'bottom-left';
  viewportTransform?: OcrAffineTransform;
}): OcrBlock[] {
  const displayBox = (bbox: PdfRect) => input.viewportTransform
    ? projectRectWithAffineTransform(bbox, input.viewportTransform) : bbox;
  const lines = input.lines
    .filter((line) => line.wordIds.length > 0 && !line.wordIds.some((id) => input.tableWordIds.has(id)))
    .map((line) => ({ line, bbox: displayBox(line.bbox) }))
    .filter(({ bbox }) => bbox.height > 0);
  const heights = input.words.map(({ bbox }) => displayBox(bbox).height)
    .filter((height) => height > 0).sort((a, b) => a - b);
  const medianHeight = heights[Math.floor(heights.length / 2)] ?? 10;
  const claimed = new Set<string>();
  const blocks: OcrBlock[] = [];
  const verticalDirection = input.viewportTransform || input.orientation === 'top-left' ? 1 : -1;
  for (const { line: rule, bbox: ruleBox } of lines) {
    if (claimed.has(rule.id) || !/^[-−–—_]+$/u.test(rule.text.trim())
      || ruleBox.width < 12 || ruleBox.height > medianHeight * 0.45) continue;
    const ruleY = ruleBox.y + ruleBox.height / 2;
    const ruleStart = ruleBox.x;
    const ruleEnd = ruleStart + ruleBox.width;
    const neighbors = lines.filter(({ line, bbox }) => line.id !== rule.id && !claimed.has(line.id)
      && line.confidence >= 0.55 && SIMPLE_TERM.test(line.text.trim()) && !PROSE.test(line.text)
      && /[\p{L}\p{N}]/u.test(line.text) && hasBalancedMathGroups(line.text)
      && bbox.x < ruleEnd && bbox.x + bbox.width > ruleStart
      && Math.abs(bbox.y + bbox.height / 2 - ruleY) < medianHeight * 2.5);
    const numerator = neighbors.filter(({ bbox }) => verticalDirection * (bbox.y + bbox.height / 2 - ruleY) < 0);
    const denominator = neighbors.filter(({ bbox }) => verticalDirection * (bbox.y + bbox.height / 2 - ruleY) > 0);
    if (numerator.length !== 1 || denominator.length !== 1) continue;
    const parts = [numerator[0].line, rule, denominator[0].line];
    for (const part of parts) claimed.add(part.id);
    const top = parts[0].text.trim();
    const bottom = parts[2].text.trim();
    blocks.push(makeBlock(input.pageIndex, parts, `${top}\n${rule.text}\n${bottom}`, `\\frac{${encodeTokens(top)}}{${encodeTokens(bottom)}}`));
  }
  for (const { line } of lines) {
    if (claimed.has(line.id) || !isMathLine(line.text)) continue;
    blocks.push(makeBlock(input.pageIndex, [line], line.text, line.confidence >= 0.55 ? equationDraft(line.text) : undefined));
  }
  return blocks;
}
