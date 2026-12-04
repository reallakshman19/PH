/** Local, bounded synthetic witness for the existing source-linked path extractor. */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { AnnotationMode, getDocument, OPS, version } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildSourceScene } from '../../src/core/cad-geometry/sourceScene';
import { portPdfPageVectorsToAnnotations } from '../../src/adapters/pdf-renderer/pdfVectorToCanvasService';
import type { AffineMatrix2D } from '../../src/core/cad-geometry/types';

const [, , file, sha] = process.argv;
const limit = 8192;
if (!file || sha !== '98b0cfe995da48b1a4c9d9eae704fec39967cbc787f0464100124f5dd969924c'
    || (await stat(file)).size > limit) {
  throw new Error('Expected a small synthetic fixture and its exact SHA-256');
}
const bytes = await readFile(file);
const digest = createHash('sha256').update(bytes).digest('hex');
if (bytes.length > limit || digest !== sha) throw new Error('Synthetic fixture identity mismatch');
const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, isEvalSupported: false, useSystemFonts: false });
try {
  const pdf = await task.promise;
  if (pdf.numPages !== 1) throw new Error('Expected one page');
  const page = await pdf.getPage(1);
  const { width, height, transform } = page.getViewport({ scale: 1 });
  if (width !== 200 || height !== 150 || page.rotate || page.userUnit !== 1) {
    throw new Error('Page outside fixture profile');
  }
  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
  const scene = buildSourceScene({
    operatorList: { fnArray, argsArray, ops: OPS }, pageNumber: 1, width, height,
    viewportTransform: transform as AffineMatrix2D,
  });
  const paths = scene.paths.map(({ id, paintingOp, subpaths }) => ({
    id, paint: paintingOp, path: subpaths.flatMap(s => s.operations.map(op => {
      switch (op.type) {
        case 'move': return ['m', op.point.x, op.point.y];
        case 'line': return ['l', op.point.x, op.point.y];
        case 'curve': return ['c', op.p1.x, op.p1.y, op.p2.x, op.p2.y, op.p3.x, op.p3.y];
        case 'close': return ['h'];
      }
    })),
  }));
  const legacy = await portPdfPageVectorsToAnnotations(page, {
    mode: 'cad', extract: { includeTextAnchors: false, minSegmentLength: 0.25 },
    import: { stitchPolylines: false, importTextLabels: false },
  });
  process.stdout.write(JSON.stringify({
    pdfjs: version, digest, space: 'unrotated 200x150 scale-1 viewport points, top-left',
    paths, outside: scene.outside,
    extractedLinePoints: legacy.extractResult.geometry.lines.map(l => [l.start.x, l.start.y, l.end.x, l.end.y]),
    editableLinePoints: legacy.annotations.map(a => a.data.points),
  }) + '\n');
} finally {
  await task.destroy();
}
