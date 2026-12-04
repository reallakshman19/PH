/** Synthetic A02 witness only. Never point this script at a customer PDF. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(process.env.CV2_MODULE_BASE
  ? pathToFileURL(resolve(process.env.CV2_MODULE_BASE, 'package.json'))
  : new URL('../../frontend/package.json', import.meta.url));
const modulePath = name => require.resolve(name);
const pdfjsVersion = require('pdfjs-dist/package.json').version;
const playwrightVersion = require('playwright/package.json').version;
assert.equal(pdfjsVersion, '5.6.205');
assert.equal(playwrightVersion, '1.60.0');
const { chromium } = require('playwright');
const directory = dirname(fileURLToPath(import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const REVISION = 'source-revision-1';

const python = spawnSync('python', ['-B', '-c', `
from base64 import b64encode as b64
from hashlib import sha256
import json
from transparency_fixture import fixture, PAGE
from reference_replay import issue_reference, verify_reference, render_reference
samples = {}
for key, source, muted in (
    ('backdrop', fixture(isolated=b'false'), fixture(isolated=b'false', page=PAGE.split(b'0 0 0 rg')[0])),
    ('knockout', fixture(knockout=b'true'), fixture(knockout=b'true', page=PAGE.split(b'0 0 0 rg')[0])),
):
    revision = '${REVISION}'
    receipt = issue_reference(source, revision)
    pin = sha256(receipt).hexdigest()
    record = verify_reference(receipt, pin, source, revision)
    samples[key] = {'source': b64(source).decode(), 'muted': b64(muted).decode(),
      'receipt': receipt.decode(), 'pin': pin, 'sourceHash': record['source_sha256'],
      'poppler': {dpi: b64(render_reference(source, dpi)).decode() for dpi in (144, 288)}}
print(json.dumps(samples))
`], { cwd: directory, encoding: 'utf8', timeout: 30000, maxBuffer: 12 * 1024 * 1024 });
assert.equal(python.status, 0, python.stderr || python.error?.message);
const fixtures = JSON.parse(python.stdout);

const markup = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Reference-only feasibility witness</title>
<h1>Reference-only feasibility witness</h1>
<button data-action="open">Open original page as reference</button>
<button data-action="import-cad">Import CAD</button><button data-action="edit-cad">Edit CAD</button>
<button data-action="export-cad">Export CAD</button>
<p role="status">No reference loaded</p>
<canvas data-dpi="144" hidden></canvas><canvas data-dpi="288" hidden></canvas>
<script type="module" src="/probe.mjs"></script></html>`;
const probe = `
import { AnnotationMode, GlobalWorkerOptions, getDocument } from '/pdf.mjs';
GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
const bytes = value => new TextEncoder().encode(value);
const hash = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', value))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('');
const status = document.querySelector('[role=status]');
const canvases = [...document.querySelectorAll('canvas')];
const fetchOk = async path => {
  const response = await fetch(path, { cache: 'no-store' });
  if (!response.ok) throw Error('Fixture unavailable');
  return response;
};
window.renderDirect = async (data, targets = canvases) => {
  const documentTask = getDocument({ data, isEvalSupported: false, disableFontFace: true });
  try {
    const pdf = await documentTask.promise;
    if (pdf.numPages !== 1) throw Error('Unexpected fixture page count');
    const page = await pdf.getPage(1);
    for (const canvas of targets) {
      const viewport = page.getViewport({ scale: Number(canvas.dataset.dpi) / 72 });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
    }
  } finally {
    await documentTask.destroy();
  }
};
window.canvasBytes = canvas => {
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  let out = '';
  for (let start = 0; start < data.length; start += 8192) out += String.fromCharCode(...data.subarray(start,start+8192));
  return btoa(out);
};
const expected = Object.freeze(JSON.parse(document.body.dataset.expected));
for (const button of document.querySelectorAll('[data-action]')) button.onclick = async () => {
  if (button.dataset.action !== 'open') {
    status.textContent = 'Denied: reference-only does not permit ' + button.dataset.action;
    return;
  }
  button.disabled = true;
  canvases.forEach(canvas => { canvas.hidden = true; canvas.width = 0; });
  try {
    const raw = await (await fetchOk('/receipt')).text();
    if (await hash(bytes(raw)) !== expected.pin) throw Error('Receipt identity mismatch');
    const receipt = JSON.parse(raw);
    if (receipt.revision !== expected.revision || receipt.mode !== 'reference-only' ||
        receipt.profile !== 'synthetic-reference-replay' || receipt.page !== 1 ||
        !['backdrop-dependent','knockout-group'].includes(receipt.reason)) throw Error('Receipt admission mismatch');
    const source = new Uint8Array(await (await fetchOk('/source')).arrayBuffer());
    if (await hash(source) !== receipt.source_sha256) throw Error('Source identity mismatch');
    await window.renderDirect(source);
    canvases.forEach(canvas => canvas.hidden = false);
    status.textContent = 'Original page opened as reference only: ' + receipt.reason;
  } catch (error) {
    status.textContent = 'Refused: ' + error.message;
  } finally {
    button.disabled = false;
  }
};
`;

const assets = {
  '/pdf.mjs': readFileSync(modulePath('pdfjs-dist/build/pdf.mjs')),
  '/pdf.worker.mjs': readFileSync(modulePath('pdfjs-dist/build/pdf.worker.mjs')),
  '/probe.mjs': Buffer.from(probe)
};
const browser = await chromium.launch({
  ...(process.env.CV2_BROWSER_EXECUTABLE ? { executablePath: process.env.CV2_BROWSER_EXECUTABLE } : {})
});
try {
  const result = { pdfjsVersion, playwrightVersion, chromium: browser.version(), fixtureOnly: true, fixtures: {} };
  for (const [name, fixture] of Object.entries(fixtures)) {
    const original = Buffer.from(fixture.source, 'base64');
    const muted = Buffer.from(fixture.muted, 'base64');
    let fault = null;
    let sourceRequests = 0;
    const server = createServer((req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (req.url === '/') {
        const expected = JSON.stringify({ pin: fixture.pin, revision: fault === 'revision' ? 'stale' : REVISION });
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(markup.replace('<h1>', "<body data-expected='" + expected + "'><h1>"));
      } else if (req.url === '/receipt') {
        res.end(fault === 'receipt' ? fixture.receipt.replace('reference-only','editable') : fixture.receipt);
      } else if (req.url === '/source') {
        sourceRequests++;
        res.end(fault === 'source' ? muted : original);
      } else if (req.url === '/muted') {
        res.end(muted);
      } else if (Object.hasOwn(assets, req.url)) {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(assets[req.url]);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port;
    const captures = [];
    const report = { denied: 0, negative: 0, scales: {}, sourceUnchanged: false };
    const open = async fn => {
      const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      let downloads = 0;
      const errors = [];
      page.on('download', () => downloads++);
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => new URL(route.request().url()).origin === url
        ? route.continue() : route.abort());
      try {
        await page.goto(url);
        await page.waitForFunction(() => typeof window.canvasBytes === 'function');
        await fn(page);
        assert.equal(downloads, 0);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    };
    try {
      for (let i = 0; i < 2; i++) await open(async page => {
        const before = sourceRequests;
        const canvasData = () => page.locator('canvas').evaluateAll(nodes =>
          nodes.map(node => window.canvasBytes(node)));
        const deny = async (action, label) => {
          // Deliberately invoke real command entry points, not just inspect disabled buttons.
          await page.getByRole('button', { name: label }).click();
          assert.equal(await page.getByRole('status').innerText(), 'Denied: reference-only does not permit ' + action);
          report.denied++;
        };
        await deny('import-cad', 'Import CAD');
        assert.equal(sourceRequests, before);
        await page.getByRole('button', { name: 'Open original page as reference' }).click();
        await page.getByText(/Original page opened as reference only/).waitFor();
        assert.equal(sourceRequests, before + 1);
        const visible = await canvasData();
        await deny('edit-cad', 'Edit CAD');
        await deny('export-cad', 'Export CAD');
        assert.equal(sourceRequests, before + 1);
        assert.deepEqual(await canvasData(), visible);
        captures.push(visible.map(item => Buffer.from(item, 'base64')));
        if (i !== 0) return;
        const seedNegative = await page.evaluate(async () => {
          const targets = [144,288].map(dpi => Object.assign(document.createElement('canvas'), { id: 'negative-' + dpi }));
          targets.forEach((node, i) => node.dataset.dpi = [144,288][i]);
          await window.renderDirect(new Uint8Array(await (await fetch('/muted')).arrayBuffer()), targets);
          return targets.map(window.canvasBytes);
        });
        for (const [index, dpi] of [144, 288].entries()) {
          const scale = dpi / 72;
          const w = 200 * scale, h = 150 * scale;
          const actual = captures[0][index];
          const negative = Buffer.from(seedNegative[index], 'base64');
          const poppler = Buffer.from(fixture.poppler[dpi], 'base64');
          const originalPixels = poppler.subarray(Buffer.byteLength('P6\n' + w + ' ' + h + '\n255\n'));
          assert.equal(actual.length, w * h * 4);
          assert.equal(originalPixels.length, w * h * 3);
          const points = { background: [5,5], stroke: [15,20], red: [45,45], overlap: [85,60], blue: [135,70], clipped: [160,70] };
          const samples = {};
          for (const [label, [x,y]] of Object.entries(points)) {
            const n = ((150-y) * scale) * w + x * scale;
            const browserRgb = [...actual.subarray(n*4,n*4+3)];
            const popplerRgb = [...originalPixels.subarray(n*3,n*3+3)];
            samples[label] = { browserRgb, popplerRgb, maxDelta: Math.max(...browserRgb.map((v,i) => Math.abs(v-popplerRgb[i]))) };
          }
          assert.ok(samples.background.maxDelta <= 1 && samples.stroke.maxDelta <= 1);
          const n = ((150 - 20) * scale) * w + 15 * scale;
          assert.notDeepEqual(actual.subarray(n*4,n*4+4), negative.subarray(n*4,n*4+4));
          let differingPixels = 0, aboveOneLsb = 0, seededNegativePixels = 0;
          for (let pixel = 0; pixel < w*h; pixel++) {
            const a = pixel*4, b = pixel*3;
            const delta = Math.max(...[0,1,2].map(channel => Math.abs(actual[a+channel] - originalPixels[b+channel])));
            if (delta > 0) differingPixels++;
            if (delta > 1) aboveOneLsb++;
            if (actual[a] !== negative[a] || actual[a+1] !== negative[a+1] || actual[a+2] !== negative[a+2]) {
              seededNegativePixels++;
            }
          }
          assert.ok(seededNegativePixels > 0);
          report.scales[dpi] = {
            totalPixels: w*h, differingPixels, aboveOneLsb, seededNegativePixels, samples,
            equivalentAtAllSamples: Object.values(samples).every(sample => sample.maxDelta <= 1)
          };
        }
      });
      assert.deepEqual(captures[0], captures[1]);
      for (fault of ['receipt','revision','source']) {
        await open(async page => {
          await page.getByRole('button', { name: 'Open original page as reference' }).click();
          await page.getByText(/^Refused:/).waitFor();
          assert.equal(await page.locator('canvas:visible').count(), 0);
          report.negative++;
        });
      }
      report.sourceUnchanged = sha(original) === fixture.sourceHash;
      assert.ok(report.sourceUnchanged);
      report.freshContextReplayIdentical = true;
      result.fixtures[name] = report;
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} finally {
  await browser.close();
}
