/** Benchmark-only comparison of page paint versus PDF annotation appearances. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { AnnotationMode, getDocument, OPS, version } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pdfLib } from '../../src/core/pdf/lazyPdfLib';
import { extractVectorsFromOperatorList } from '../../src/core/cad-geometry/pdfOperatorVectorExtractor';
import { buildSourceScene } from '../../src/core/cad-geometry/sourceScene';
import type { AffineMatrix2D } from '../../src/core/cad-geometry/types';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function fixture() {
  const { PDFDocument } = await pdfLib();
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([200, 150]);
  page.drawLine({ start: { x: 10, y: 15 }, end: { x: 80, y: 15 }, thickness: 2 });
  const appearance = pdf.context.register(pdf.context.flateStream(
    '2 w 4 4 m 36 4 l S 4 16 m 36 16 l S\n',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 40, 40], Resources: {} },
  ));
  page.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [90, 60, 130, 100], F: 4, AP: { N: appearance },
  })));
  return pdf.save();
}

const [, , file, expectedDigest] = process.argv;
const controlled = file === '--fixture';
if (!controlled && (!file || !/^[a-f0-9]{64}$/.test(expectedDigest ?? ''))) {
  throw new Error('Pass --fixture or a local PDF path and its pinned SHA-256');
}
const source = controlled ? await fixture() : await readFile(file);
const before = digest(source);
if (source.length > 24 * 1024 ** 2 || (!controlled && before !== expectedDigest)) {
  throw new Error('Source size or identity check failed');
}
const task = getDocument({ data: new Uint8Array(source), verbosity: 0, isEvalSupported: false, useSystemFonts: false });
try {
  const pdf = await task.promise;
  if (pdf.numPages > 5) throw new Error('Use a local development extract of at most five pages');
  const summary = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const enable = await page.getOperatorList({ annotationMode: AnnotationMode.ENABLE });
    const disable = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
    const list = (r: typeof enable) => ({ fnArray: r.fnArray, argsArray: r.argsArray, ops: OPS });
    const viewportTransform = viewport.transform as AffineMatrix2D;
    const harvest = (r: typeof enable) => extractVectorsFromOperatorList(list(r), {
      pageNumber, pageWidth: viewport.width, pageHeight: viewport.height,
      viewportTransform, extractOptions: { pathsOnly: true },
    }).geometry.paths;
    const full = harvest(enable);
    const filtered = harvest(disable);
    const scene = buildSourceScene({
      operatorList: list(disable), pageNumber, width: viewport.width,
      height: viewport.height, viewportTransform,
    });
    const byId = new Map(filtered.map(p => [p.id, p]));
    const sceneMatches = scene.paths.every(({ bounds, ...path }) => {
      void bounds;
      return same(byId.get(path.id), path);
    });
    const retainedPrefix = filtered.every((path, i) => same(full[i], path));
    const extraPaths = full.slice(filtered.length);
    const suffix = enable.fnArray.slice(disable.fnArray.length);
    let depth = 0, annotationSpans = 0, outsideAppearanceOps = 0;
    for (const op of suffix) {
      if (op === OPS.beginAnnotation) { depth++; annotationSpans++; }
      else if (op === OPS.endAnnotation) { if (--depth < 0) outsideAppearanceOps++; }
      else if (depth === 0) outsideAppearanceOps++;
    }
    summary.push({
      pageNumber, enabled: full.length, disabled: filtered.length, preview: scene.paths.length,
      outsidePageBounds: scene.outside,
      samePageOpcodes: disable.fnArray.every((op, i) => enable.fnArray[i] === op),
      samePageOperatorArgs: disable.argsArray.every((args, i) => same(enable.argsArray[i], args)),
      exactRetainedPathPrefix: retainedPrefix, sceneMatches, pathsAccountedFor: filtered.length === scene.paths.length + scene.outside,
      annotationSpans, outsideAppearanceOps, balanced: depth === 0,
      uniqueAdditionalPathIds: new Set(extraPaths.map(p => p.id)).size,
    });
  }
  if (controlled) {
    const [r] = summary;
    if (summary.length !== 1 || r.enabled !== 3 || r.disabled !== 1 || r.preview !== 1
        || !r.exactRetainedPathPrefix || !r.sceneMatches || !r.pathsAccountedFor
        || r.annotationSpans !== 1 || !r.balanced || r.outsideAppearanceOps !== 0
        || r.uniqueAdditionalPathIds !== 2) {
      throw new Error('Synthetic annotation appearance count/identity check failed');
    }
  }
  const sourceUnchanged = controlled || digest(await readFile(file)) === before;
  if (!sourceUnchanged) throw new Error('Local source changed during inspection');
  process.stdout.write(JSON.stringify({ pdfjs: version, summary, sourceUnchanged }) + '\n');
} finally {
  await task.destroy();
}
