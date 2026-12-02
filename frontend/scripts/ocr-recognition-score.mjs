import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [goldPath, resultPath, baselineScorePath] = process.argv.slice(2);
if (!goldPath || !resultPath) {
  throw new Error('Usage: node scripts/ocr-recognition-score.mjs <gold.json> <project-ocr-result.json> [baseline-score.json]');
}

const goldBytes = readFileSync(goldPath);
const gold = JSON.parse(goldBytes.toString('utf8'));
const goldSha256 = createHash('sha256').update(goldBytes).digest('hex');
const payload = JSON.parse(readFileSync(resultPath, 'utf8'));
if (gold.schema !== 'pdfhub-gravitation-independent-gold-v1' || !Array.isArray(payload.result?.pages)) {
  throw new Error('The private gold manifest or project OCR result has an unsupported format.');
}
const fingerprint = `sha256:${gold.sourceSha256.toLowerCase()}`;
if (payload.result.documentFingerprint !== fingerprint || payload.manifest?.documentFingerprint !== fingerprint) {
  throw new Error('The project OCR result belongs to a different source PDF.');
}
const pages = new Map(payload.result.pages.map((page) => [page.pageNumber ?? page.pageIndex + 1, page]));

function toNormalizedBox(page, box) {
  if (!box) return undefined;
  if (page.geometryProvenance !== 'pdf-user-space-v2' || page.viewportTransform?.length !== 6) {
    throw new Error(`Page ${page.pageIndex + 1} is missing its saved viewport transform.`);
  }
  const [a, b, c, d, e, f] = page.viewportTransform;
  const transform = (x, y) => [(a * x + c * y + e) / page.width, (b * x + d * y + f) / page.height];
  const { x, y, width, height } = box;
  const points = [transform(x, y), transform(x + width, y), transform(x, y + height), transform(x + width, y + height)];
  const xs = points.map(([px]) => px);
  const ys = points.map(([, py]) => py);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function centerIn(box, region, polygon) {
  if (!box) return false;
  const x = (box[0] + box[2]) / 2;
  const y = (box[1] + box[3]) / 2;
  if (x < region[0] || x > region[2] || y < region[1] || y > region[3]) return false;
  if (!polygon) return true;
  let inside = false;
  for (const [index, [ax, ay]] of polygon.entries()) {
    const [bx, by] = polygon[(index + 1) % polygon.length];
    if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) inside = !inside;
  }
  return inside;
}

function iou(a, b) {
  if (!a || !b) return 0;
  const intersection = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
    * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const area = (box) => (box[2] - box[0]) * (box[3] - box[1]);
  return intersection ? intersection / (area(a) + area(b) - intersection) : 0;
}

function editDistance(expected, received) {
  let previous = Array.from({ length: received.length + 1 }, (_, index) => index);
  for (const [expectedIndex, item] of expected.entries()) {
    const current = [expectedIndex + 1];
    for (const [receivedIndex, token] of received.entries()) {
      current.push(Math.min(
        previous[receivedIndex + 1] + 1,
        current[receivedIndex] + 1,
        previous[receivedIndex] + (item === token ? 0 : 1),
      ));
    }
    previous = current;
  }
  return previous[received.length];
}

const normalizeText = (text) => text.normalize('NFC').trim().replace(/\s+/gu, ' ');
const splitWords = (text) => text ? text.split(' ') : [];
const normalizeProse = (text) => normalizeText(text).toLocaleLowerCase('en').replace(/[^\p{L}\p{N}\s]/gu, '');
const normalizeMath = (text) => text.trim().replace(/^\$+|\$+$/g, '')
  .replace(/\\[,! ]|\s+/gu, '').replace(/([_^])\{([0-9A-Za-z])\}/g, '$1$2');

function scoreProse(region) {
  const page = pages.get(region.page);
  const words = page?.words.filter((word) => centerIn(toNormalizedBox(page, word.bbox),
    region.boxXyxyNormalizedTopOrigin, region.polygonNormalizedTopOrigin)) ?? [];
  const observed = normalizeText(words.map((word) => word.text).join(' '));
  const strict = normalizeText(region.expected);
  const prose = normalizeProse(strict);
  return {
    id: region.id, page: region.page, set: region.set,
    strictWordErrors: editDistance(splitWords(strict), splitWords(observed)), strictWords: splitWords(strict).length,
    normalizedWordErrors: editDistance(splitWords(prose), splitWords(normalizeProse(observed))), normalizedWords: splitWords(prose).length,
    characterErrors: editDistance(Array.from(strict), Array.from(observed)), characters: Array.from(strict).length,
  };
}

function scoreEquations(set) {
  const expected = gold.equations.filter((entry) => entry.set === set);
  const negatives = gold.equationNegatives.filter((entry) => entry.set === set);
  const scope = [...expected, ...negatives];
  const observed = Array.from(pages.values()).flatMap((page) => page.blocks
    .filter((block) => block.type === 'equation')
    .map((block) => ({ page: page.pageNumber ?? page.pageIndex + 1, box: toNormalizedBox(page, block.bbox), latex: block.latex })));
  const candidates = observed.filter((item) => scope.some((entry) => entry.page === item.page
    && (centerIn(item.box, entry.boxXyxyNormalizedTopOrigin) || iou(item.box, entry.boxXyxyNormalizedTopOrigin) >= 0.5)));
  const pairs = expected.flatMap((region) => candidates.flatMap((candidate, candidateIndex) => {
    if (candidate.page !== region.page) return [];
    const overlap = iou(candidate.box, region.boxXyxyNormalizedTopOrigin);
    return overlap >= 0.5 ? [{ region, candidate, candidateIndex, overlap }] : [];
  })).sort((first, second) => second.overlap - first.overlap);
  const matched = new Map();
  const used = new Set();
  for (const pair of pairs) {
    if (matched.has(pair.region.id) || used.has(pair.candidateIndex)) continue;
    matched.set(pair.region.id, pair);
    used.add(pair.candidateIndex);
  }
  const rows = expected.map((region) => {
    const pair = matched.get(region.id);
    return { id: region.id, grade: region.grade, matched: Boolean(pair),
      exact: typeof pair?.candidate.latex === 'string' && normalizeMath(pair.candidate.latex) === normalizeMath(region.expected) };
  });
  return {
    expected: expected.length, observed: candidates.length, matched: matched.size,
    onNegativeRegions: candidates.filter((item) => negatives.some((negative) => negative.page === item.page
      && centerIn(item.box, negative.boxXyxyNormalizedTopOrigin))).length,
    simpleExact: rows.filter(({ grade, exact }) => grade === 'simple' && exact).length,
    simpleExpected: rows.filter(({ grade }) => grade === 'simple').length,
    complexMatched: rows.filter(({ grade, matched: hit }) => grade === 'complex' && hit).length,
    complexExpected: rows.filter(({ grade }) => grade === 'complex').length,
    rows,
  };
}

function scoreAnswerKey(table) {
  const page = pages.get(table.page);
  if (!page) return { page: table.page, expected: 77, correct: 0, groups: [] };
  const [x0, y0, x1, y1] = table.cropPdfPoints;
  const crop = [x0 / page.width, y0 / page.height, x1 / page.width, y1 / page.height];
  const text = normalizeText(page.words.filter((word) => centerIn(toNormalizedBox(page, word.bbox), crop))
    .map((word) => word.text).join(' '));
  const groups = table.groups.map(({ label, pairs }, index) => {
    const start = text.toUpperCase().indexOf(label);
    const following = table.groups[index + 1];
    const end = following ? text.toUpperCase().indexOf(following.label, start + label.length) : -1;
    const body = start < 0 ? '' : text.slice(start + label.length, end < 0 ? undefined : end);
    const answers = new Map();
    for (const [, number, letter] of body.matchAll(/\b(\d{1,2})[.:)]\s*([abcd])\b/giu)) {
      const atNumber = answers.get(Number(number)) ?? new Set();
      atNumber.add(letter.toLowerCase());
      answers.set(Number(number), atNumber);
    }
    const correct = pairs.filter(([number, letter]) => answers.get(number)?.size === 1 && answers.get(number).has(letter)).length;
    return { label, headingFound: start >= 0, expected: pairs.length, observed: answers.size, correct };
  });
  return { page: table.page, expected: groups.reduce((sum, group) => sum + group.expected, 0),
    correct: groups.reduce((sum, group) => sum + group.correct, 0), groups };
}

const prose = gold.prose.map(scoreProse);
const sets = ['calibration', 'held-out'];
const proseTotals = Object.fromEntries(sets.map((set) => {
  const rows = prose.filter((region) => region.set === set);
  const fields = ['strictWordErrors', 'strictWords', 'normalizedWordErrors', 'normalizedWords', 'characterErrors', 'characters'];
  return [set, Object.fromEntries(fields.map((field) => [field, rows.reduce((sum, region) => sum + region[field], 0)]))];
}));
const equations = Object.fromEntries(sets.map((set) => [set, scoreEquations(set)]));
const answerKey = scoreAnswerKey(gold.tables.find((table) => table.disposition === 'numbered-answer-key'));
const report = { sourceSha256: gold.sourceSha256, goldSha256, proseTotals, prose, equations, answerKey };
if (baselineScorePath) {
  const baseline = JSON.parse(readFileSync(baselineScorePath, 'utf8').replace(/^\uFEFF/u, ''));
  if (baseline.goldSha256 !== goldSha256 || baseline.sourceSha256 !== gold.sourceSha256) {
    throw new Error('Baseline statistics use a different source or a different gold manifest.');
  }
  const heldOut = proseTotals['held-out'];
  const reference = baseline.proseTotals['held-out'];
  const baselineRate = reference.normalizedWordErrors / reference.normalizedWords;
  const limit = baselineRate < 0.05 ? baselineRate : 0.9 * baselineRate;
  const eq = equations['held-out'];
  const simpleMatched = eq.rows.filter(({ grade, matched }) => grade === 'simple' && matched).length;
  report.gates = {
    heldOutWordError: heldOut.normalizedWordErrors / heldOut.normalizedWords <= limit,
    characterErrorBySet: sets.every((set) => proseTotals[set].characterErrors / proseTotals[set].characters
      <= baseline.proseTotals[set].characterErrors / baseline.proseTotals[set].characters + 0.01),
    equationPrecision: eq.observed > 0 && eq.matched / eq.observed >= 0.95,
    simpleEquationRecall: simpleMatched / eq.simpleExpected >= 0.90,
    simpleEquationExact: eq.simpleExact / eq.simpleExpected >= 0.90,
    complexEquationRecall: eq.complexMatched / eq.complexExpected >= 0.90,
    answerKeyAssociations: answerKey.correct === answerKey.expected,
  };
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
