/** Run using the repository's pinned dependencies and Node 22, on Linux or Windows. */
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const audit = process.argv[2] === '--annotation-audit';
const args = process.argv.slice(audit ? 3 : 2);
const entry = audit ? 'annotation-mode-audit.ts' : 'probe.ts';
const frontend = fileURLToPath(new URL('../../frontend/', import.meta.url));
const fd = createRequire(join(frontend, 'package.json'));
const runner = createRequire(fd.resolve('vitest/package.json'));
const vite = createRequire(runner.resolve('vite/package.json'));
const esbuild = await import(pathToFileURL(vite.resolve('esbuild')).href);
const scratch = await mkdtemp(join(frontend, 'node_modules', '.canvas-v2-'));
try {
  const outfile = join(scratch, 'probe.mjs');
  await esbuild.build({
    entryPoints: [join(frontend, 'benchmarks', 'canvas-v2', entry)],
    outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external',
  });
  const child = spawnSync(process.execPath, [outfile, ...args], { stdio: 'inherit' });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally {
  await rm(scratch, { recursive: true, force: true });
}
