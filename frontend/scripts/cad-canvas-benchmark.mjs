import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(frontend, 'test-results', 'cad-canvas');
const reportPath = path.join(output, 'results.json');
const csvPath = path.join(output, 'checks.csv');
mkdirSync(output, { recursive: true });
rmSync(reportPath, { force: true });
rmSync(csvPath, { force: true });

function run(args, env = process.env) {
  const result = spawnSync(process.execPath, args, { cwd: frontend, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

const buildStatus = run(['node_modules/vite/bin/vite.js', 'build', '--manifest']);
if (buildStatus !== 0) process.exit(buildStatus);

const benchmarkEnv = { ...process.env };
delete benchmarkEnv.PLAYWRIGHT_BASE_URL;
const status = run([
  'node_modules/@playwright/test/cli.js', 'test', 'e2e/cad-canvas-benchmark.spec.ts',
  '--project=chromium', '--workers=1', '--retries=0', '--reporter=line,json',
  '--repeat-each', process.env.CAD_CANVAS_REPEATS ?? '1',
  '--output', path.join(output, 'artifacts'),
], {
  ...benchmarkEnv,
  CAD_CANVAS_BENCHMARK: '1',
  PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath,
});

if (existsSync(reportPath)) {
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const rows = [['case', 'fixture', 'check', 'unit', 'expected', 'observed', 'status']];
  const timings = [];
  function collect(suite) {
    for (const spec of suite.specs) {
      for (const test of spec.tests) {
        for (const result of test.results) {
          for (const attachment of result.attachments) {
            if (!attachment.body) continue;
            if (attachment.name === 'cad-canvas-check') {
              const check = JSON.parse(Buffer.from(attachment.body, 'base64').toString('utf8'));
              rows.push([
                spec.title, check.fixture, check.check, check.unit,
                JSON.stringify(check.expected), JSON.stringify(check.observed), check.status,
              ]);
            }
            if (result.status === 'passed' && attachment.name === 'cad-canvas-timing') {
              timings.push(JSON.parse(Buffer.from(attachment.body, 'base64').toString('utf8')));
            }
          }
          if (result.status !== 'passed') {
            rows.push([spec.title, 'R01', 'browser scenario', '', 'passed', result.status, 'FAIL']);
          }
        }
      }
    }
    for (const child of suite.suites ?? []) collect(child);
  }
  for (const suite of report.suites) collect(suite);
  const csv = rows.map((row) => row.map((value) => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\n');
  writeFileSync(csvPath, `${csv}\n`);
  if (timings.length > 0) {
    const metrics = ['pdfOpenMs', 'regionPortMs', 'activate3dMs'];
    const summary = Object.fromEntries(metrics.map((name) => {
      const ordered = timings.map((sample) => sample[name]).sort((a, b) => a - b);
      const percentile = (fraction) => ordered[Math.ceil(fraction * ordered.length) - 1];
      return [name, { p50: percentile(0.5), p95: percentile(0.95) }];
    }));
    report.cadCanvasTimings = { sampleCount: timings.length, summary, samples: timings };
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  }
}

process.exitCode = status;
