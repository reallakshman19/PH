/** Non-production Canvas V2 A00/A02 probe. Run via scripts/canvas-v2/run-probe.mjs. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { pdfLib } from '../../src/core/pdf/lazyPdfLib';
import { getDocument, OPS, version } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { extractVectorsFromOperatorList } from '../../src/core/cad-geometry/pdfOperatorVectorExtractor';
import { parseContentStreamVectors } from '../../src/core/cad-geometry/pdfVectorStreamParser';
import { convertPdfVectorsToAnnotations } from '../../src/core/cad-geometry/pdfToCanvasAnnotations';
import type { CadHarvestedPageGeometry } from '../../src/core/cad-geometry/types';

function summarise(g: CadHarvestedPageGeometry, controlled: boolean) {
  const counts = { lines: g.lines.length, cubics: g.beziers.length, paths: g.paths.length };
  if (!controlled) return counts;
  return {
    ...counts,
    pathIds: g.paths.map((p) => p.id),
    closedSubpaths: g.paths.flatMap((p) => p.subpaths).filter((s) => s.isClosed).length,
    segments: g.lines.map((s) => [s.start.x, s.start.y, s.end.x, s.end.y]),
    curves: g.beziers.map((s) => [s.p0, s.p1, s.p2, s.p3].flatMap(({ x, y }) => [x, y])),
  };
}

const [, , file, pageArg, mode] = process.argv;
if (!file || !/^\d+$/.test(pageArg ?? '') || Number(pageArg) < 1 || !['synthetic', 'local-real'].includes(mode)) {
  throw new Error('Provide <PDF path> <1-based page> <synthetic|local-real>');
}
const pageNumber = Number(pageArg);
const bytes = await readFile(file);
if (bytes.length > 24 * 1024 ** 2) throw new Error('Feasibility probe input limit: 24 MiB');
const sha = createHash('sha256').update(bytes).digest('hex');
const { PDFDocument, PDFRawStream, decodePDFRawStream } = await pdfLib();
const oldDoc = await PDFDocument.load(bytes);
const rawPage = oldDoc.getPage(pageNumber - 1);
const contents = rawPage.node.Contents();
const streams = contents instanceof PDFRawStream ? [contents] : contents?.asArray()
  .map((ref) => oldDoc.context.lookup(ref));
const options = { pageNumber, pageWidth: rawPage.getWidth(), pageHeight: rawPage.getHeight() };
const rawStart = performance.now();
// This tests only the existing page-content parser, not a resource-aware raw interpreter.
const raw = streams?.length && streams.every((s) => s instanceof PDFRawStream)
  ? parseContentStreamVectors(streams.map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString('latin1')).join('\n'), options)
  : undefined;
const rawMs = performance.now() - rawStart;
const doc = await getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false }).promise;
try {
  const page = await doc.getPage(pageNumber);
  const operatorStart = performance.now();
  const { fnArray, argsArray } = await page.getOperatorList();
  const present = {
    clipEvents: fnArray.filter((op) => op === OPS.clip || op === OPS.eoClip).length,
    formBegin: fnArray.filter((op) => op === OPS.paintFormXObjectBegin).length,
    textPaint: fnArray.filter((op) => op === OPS.showText || op === OPS.showSpacedText).length,
  };
  // Deliberately retain bottom-left PDF units for this controlled comparison.
  const { geometry } = extractVectorsFromOperatorList({ fnArray, argsArray, ops: OPS }, options);
  const pdfjsMs = performance.now() - operatorStart;
  const legacy = convertPdfVectorsToAnnotations(geometry, { pageNumber, timestamp: 0 });
  const legacyWithoutStitching = convertPdfVectorsToAnnotations(geometry, {
    pageNumber, timestamp: 0, stitchPolylines: false,
  });
  process.stdout.write(JSON.stringify({
    mode, pageNumber, sha256: sha, bytes: bytes.length, pdfjs: version,
    comparisonSpace: 'unrotated native PDF user units (not screen coordinates)',
    raw: raw ? summarise(raw, mode === 'synthetic') : null, rawMs,
    pdfjsOperatorList: { total: fnArray.length, ...present, ...summarise(geometry, mode === 'synthetic') },
    pdfjsMs, legacyAnnotations: legacy.annotations.length, legacyStats: legacy.stats,
    legacyWithoutStitching: { annotations: legacyWithoutStitching.annotations.length, ...legacyWithoutStitching.stats },
  }, null, 2) + '\n');
} finally {
  await doc.destroy();
}
