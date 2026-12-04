/** Synthetic falsifiers for the legacy editable CAD/pipe port, not product code. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { AnnotationMode, getDocument, OPS, version } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { portPdfPageVectorsToAnnotations } from '../../src/adapters/pdf-renderer/pdfVectorToCanvasService';
import { buildSourceScene } from '../../src/core/cad-geometry/sourceScene';
import { pdfLib } from '../../src/core/pdf/lazyPdfLib';

if (process.argv.length !== 2) throw new Error('This audit only runs its built-in synthetic fixture.');

const { PDFDocument, StandardFonts } = await pdfLib();
const fixture = await PDFDocument.create({ updateMetadata: false });
const addDrawing = (paint: string) => {
  const page = fixture.addPage([240, 150]);
  page.node.addContentStream(fixture.context.register(fixture.context.flateStream(paint)));
  return page;
};
addDrawing('0.4 w 20 30 m 80 110 140 110 200 30 c S\n');
addDrawing([
  '0.4 w',
  '20 40 m 60 40 l S 61.25 40 m 100 40 l S', // Within 1.5 pt, not touching.
  '20 80 m 60 80 l S 61.75 80 m 100 80 l S', // Outside 1.5 pt.
].join('\n'));
const legend = addDrawing('0.4 w 20 44 m 110 44 l S 135 100 m 215 100 l S\n');
// The two strokes are legend underlines, with no pipe tag or connection evidence.
legend.drawText('NOTES', { x: 21, y: 49, size: 8, font: await fixture.embedFont(StandardFonts.Helvetica) });

const source = await fixture.save();
const task = getDocument({
  data: new Uint8Array(source), verbosity: 0, isEvalSupported: false, useSystemFonts: false,
});
try {
  const pdf = await task.promise;
  const curvePage = await pdf.getPage(1);
  const curvePort = await portPdfPageVectorsToAnnotations(curvePage, { mode: 'cad' });
  assert.equal(curvePort.extractResult.geometry.beziers.length, 1);
  const oldCurve = curvePort.annotations[0]?.data.points;
  assert.equal(curvePort.annotations.length, 1);
  assert.ok(oldCurve);
  assert.deepEqual(oldCurve, [20, 120, 65, 75, 110, 60, 155, 75, 200, 120]);
  // Independently derived polynomial: x(t)=20+180t, top-down y(t)=120-240t(1-t).
  // Measure vertical separation at the four chord midpoints, not Euclidean error.
  const curveMidpointErrors = [1, 3, 5, 7].map((odd, i) => {
    const t = odd / 8;
    const exactY = 120 - 240 * t * (1 - t);
    return Math.abs((oldCurve[2*i+1] + oldCurve[2*i+3]) / 2 - exactY);
  });
  assert.deepEqual(curveMidpointErrors, [3.75, 3.75, 3.75, 3.75]);

  const sceneFor = async (page: typeof curvePage) => {
    const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
    const { width, height, transform } = page.getViewport({ scale: 1 });
    return buildSourceScene({
      operatorList: { fnArray, argsArray, ops: OPS }, pageNumber: page.pageNumber,
      width, height, viewportTransform: [transform[0], transform[1], transform[2], transform[3], transform[4], transform[5]],
    });
  };
  const curveScene = await sceneFor(curvePage);
  assert.equal(curveScene.paths.length, 1);
  assert.deepEqual(curveScene.paths[0].subpaths.flatMap(s => s.operations), [
    { type: 'move', point: { x: 20, y: 120 } },
    { type: 'curve', p1: { x: 80, y: 40 }, p2: { x: 140, y: 40 }, p3: { x: 200, y: 120 } },
  ]);

  const gaps = await pdf.getPage(2);
  const joined = await portPdfPageVectorsToAnnotations(gaps, { mode: 'cad' });
  const separate = await portPdfPageVectorsToAnnotations(gaps, { mode: 'cad', import: { stitchPolylines: false } });
  const rows = (r: typeof joined, y: number) => r.annotations.map(a => a.data.points)
    .filter((p): p is number[] => Array.isArray(p) && p[1] === y);
  assert.deepEqual(rows(joined, 110), [[20, 110, 60, 110, 100, 110]]);
  assert.deepEqual(rows(joined, 70), [[20, 70, 60, 70], [61.75, 70, 100, 70]]);
  assert.deepEqual(rows(separate, 110), [[20, 110, 60, 110], [61.25, 110, 100, 110]]);
  const gapScene = await sceneFor(gaps);
  assert.deepEqual(gapScene.paths.map(p => p.subpaths.flatMap(s => s.operations.map(op =>
    op.type === 'move' || op.type === 'line' ? op.point : null))), [
    [{ x: 20, y: 110 }, { x: 60, y: 110 }],
    [{ x: 61.25, y: 110 }, { x: 100, y: 110 }],
    [{ x: 20, y: 70 }, { x: 60, y: 70 }],
    [{ x: 61.75, y: 70 }, { x: 100, y: 70 }],
  ]);

  const legendPage = await pdf.getPage(3);
  const cad = await portPdfPageVectorsToAnnotations(legendPage, { mode: 'cad', import: { importTextLabels: false } });
  const pipe = await portPdfPageVectorsToAnnotations(legendPage, { mode: 'pipe', import: { importTextLabels: false } });
  const pipeNoLabels = await portPdfPageVectorsToAnnotations(legendPage, {
    mode: 'pipe', attachBranchLabels: false, import: { importTextLabels: false },
  });
  const marked = (r: typeof pipe) => r.annotations.filter(a => a.data.isPipeRun);
  assert.equal(cad.annotations.length, 2);
  assert.equal(marked(cad).length, 0);
  assert.equal(marked(pipe).length, 2);
  assert.equal(pipe.attachedBranchCount, 1);
  assert.deepEqual(marked(pipe).map(a => a.data.branchName ?? null), ['NOTES', null]);
  assert.equal(marked(pipeNoLabels).length, 2);
  assert.equal(pipeNoLabels.attachedBranchCount, 0);

  process.stdout.write(JSON.stringify({
    fixtureSha256: createHash('sha256').update(source).digest('hex'), pdfjs: version,
    curve: { legacyChords: 4, verticalMidpointErrorsPt: curveMidpointErrors, sourceSceneCubics: 1 },
    stitch: { joinedGapPt: 1.25, retainedGapPt: 1.75, sourceScenePaths: 4, stitchedObjects: joined.annotations.length },
    pipe: { draftingStrokes: cad.annotations.length, markedPipeRuns: marked(pipe).length, attachedNonTag: 'NOTES',
      markedWithAutoBranchLabelsOff: marked(pipeNoLabels).length },
  }, null, 2) + '\n');
} finally {
  await task.destroy();
}
