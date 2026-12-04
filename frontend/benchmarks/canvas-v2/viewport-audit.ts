/** Synthetic reference anchors for page boxes, right-angle rotation, and scale. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AnnotationMode, getDocument, OPS, version } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { invertAffineMatrix, transformPoint } from '../../src/core/cad-geometry/matrix';
import { buildSourceScene, type SourceScene } from '../../src/core/cad-geometry/sourceScene';
import type { AffineMatrix2D } from '../../src/core/cad-geometry/types';
import { pdfLib } from '../../src/core/pdf/lazyPdfLib';

if (process.argv.length !== 2) throw new Error('This audit only runs its built-in synthetic fixture.');

const { PDFDocument, degrees } = await pdfLib();
const fixture = await PDFDocument.create({ updateMetadata: false });
// Literal viewport coordinates derived from the CropBox and source points,
// not from PDF.js. The first stroke has an additional noncommuting page CTM.
const truth = [
  { rotation: 0, size: [160, 100], inside: [15, 80, 55, 60], crossing: [-20, 50, 45, 50],
    ink: [[35, 70], [5, 50]], white: [35, 92] },
  { rotation: 90, size: [100, 160], inside: [20, 15, 40, 55], crossing: [50, -20, 50, 45],
    ink: [[30, 35], [50, 5]], white: [8, 35] },
  { rotation: 180, size: [160, 100], inside: [145, 20, 105, 40], crossing: [180, 50, 115, 50],
    ink: [[125, 30], [155, 50]], white: [125, 8] },
  { rotation: 270, size: [100, 160], inside: [80, 145, 60, 105], crossing: [50, 180, 50, 115],
    ink: [[70, 125], [50, 155]], white: [92, 125] },
];
for (const { rotation } of truth) {
  const page = fixture.addPage([240, 180]);
  page.setMediaBox(-20, 0, 240, 180);
  page.setCropBox(30, 40, 160, 100);
  page.setRotation(degrees(rotation));
  const path = [
    '2 w',
    'q 1 0.5 0 1 5 -5 cm 40 45 m 80 45 l S Q', // source (45,60)–(85,80)
    '10 90 m 75 90 l S', // crosses CropBox left edge at (30,90)
    '0 160 m 15 160 l S', // fully outside CropBox
  ].join('\n');
  page.node.addContentStream(fixture.context.register(fixture.context.flateStream(path)));
}

function coords(scene: SourceScene) {
  return scene.paths.map(p => p.subpaths.flatMap(s => s.operations.flatMap(op => {
    if (op.type !== 'move' && op.type !== 'line') throw new Error('Unexpected primitive');
    return [op.point.x, op.point.y];
  })));
}

const bytes = await fixture.save();
const dir = await mkdtemp(join(tmpdir(), 'cv2-viewport-'));
const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, isEvalSupported: false, useSystemFonts: false });
try {
  const file = join(dir, 'viewport-fixture.pdf');
  await writeFile(file, bytes);
  const pdf = await task.promise;
  assert.equal(pdf.numPages, truth.length);
  const checks = [];
  for (const [idx, expected] of truth.entries()) {
    const pageNumber = idx + 1;
    const page = await pdf.getPage(pageNumber);
    const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
    const operatorList = { fnArray, argsArray, ops: OPS };
    assert.equal(page.rotate, expected.rotation);
    assert.deepEqual(page.view, [30, 40, 190, 140]);

    for (const scale of [1, 1.75]) {
      const viewport = page.getViewport({ scale });
      const { width, height } = viewport;
      const viewportTransform = viewport.transform as AffineMatrix2D;
      assert.deepEqual([width, height], expected.size.map(n => n * scale));
      const input = { operatorList, pageNumber, width, height, viewportTransform };
      const full = buildSourceScene(input);
      const fullCoords = coords(full);
      assert.deepEqual(fullCoords, [expected.inside, expected.crossing].map(path => path.map(n => n * scale)));
      assert.equal(full.outside, 1);
      const contained = buildSourceScene({ ...input, regionPolicy: 'contained' });
      assert.deepEqual(coords(contained), [fullCoords[0]]);
      assert.equal(contained.crossing, 1);
      assert.equal(contained.outside, 1);
      const inverse = invertAffineMatrix(viewportTransform);
      assert.ok(inverse);
      const [x0, y0, x1, y1] = fullCoords[0];
      const actual = [transformPoint({ x: x0, y: y0 }, inverse), transformPoint({ x: x1, y: y1 }, inverse)];
      for (const [i, p] of actual.entries()) {
        const anchor = [{ x: 45, y: 60 }, { x: 85, y: 80 }][i];
        assert.ok(Math.hypot(p.x - anchor.x, p.y - anchor.y) < 1e-9);
      }
      // Fail if a MediaBox origin is used instead of the actual CropBox.
      const mediaBoxOnly: AffineMatrix2D = [scale, 0, 0, -scale, 20 * scale, 180 * scale];
      assert.notDeepEqual(coords(buildSourceScene({ ...input, viewportTransform: mediaBoxOnly }))[0], fullCoords[0]);
      if (expected.rotation !== 0) {
        const unrotated = page.getViewport({ scale, rotation: 0 }).transform as AffineMatrix2D;
        assert.notDeepEqual(coords(buildSourceScene({ ...input, viewportTransform: unrotated }))[0], fullCoords[0]);
      }
    }

    // Independent original-PDF reference, not a rendering of the extracted paths.
    const command = spawnSync('pdftoppm', ['-f', String(pageNumber), '-l', String(pageNumber),
      '-r', '144', '-cropbox', '-gray', '-singlefile', file], { timeout: 15000, maxBuffer: 512 * 1024 });
    if (command.error) throw command.error;
    assert.equal(command.status, 0, command.stderr.toString());
    const buffer = command.stdout;
    const [w, h] = expected.size.map(x => 2 * x);
    const header = Buffer.from(`P5\n${w} ${h}\n255\n`);
    assert.deepEqual(buffer.subarray(0, header.length), header);
    assert.equal(buffer.length, header.length + w * h);
    const pixel = ([x, y]: number[]) => buffer[header.length + Math.floor(2 * y) * w + Math.floor(2 * x)];
    for (const point of expected.ink) assert.ok(pixel(point) < 128);
    assert.equal(pixel(expected.white), 255);
    checks.push({ rotation: expected.rotation, twoScales: true, cropAnchors: true, sourceRoundTrip: true,
      outsidePaths: 1, cropCrossingHeldWhenContained: 1, referencePixels: 3 });
  }
  process.stdout.write(JSON.stringify({
    fixtureSha256: createHash('sha256').update(bytes).digest('hex'), pdfjs: version,
    referenceDpi: 144, checks, editableCropFidelityQualified: false,
  }, null, 2) + '\n');
} finally {
  await task.destroy();
  await rm(dir, { recursive: true, force: true });
}
