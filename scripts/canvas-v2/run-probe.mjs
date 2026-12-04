/** Run using the repository's pinned dependencies and Node 22, on Linux or Windows. */
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const entries = new Map([
  ['--annotation-audit', 'annotation-mode-audit.ts'],
  ['--legacy-geometry-audit', 'legacy-geometry-audit.ts'],
  ['--occurrence-paths', 'occurrence-paths.ts'],
  ['--viewport-audit', 'viewport-audit.ts'],
]);
const selected = entries.get(process.argv[2]);
const args = process.argv.slice(selected ? 3 : 2);
const entry = selected ?? 'probe.ts';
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
    tsconfig: join(frontend, 'tsconfig.app.json'),
    // Use the same pinned PDF.js package's Node-compatible entry in the app adapter.
    plugins: [{
      name: 'canvas-v2-node-pdfjs',
      setup(build) {
        build.onResolve({ filter: /^pdfjs-dist$/ }, () => ({
          path: 'pdfjs-dist/legacy/build/pdf.mjs', external: true,
        }));
      },
    }],
  });
  const child = spawnSync(process.execPath, [outfile, ...args], { stdio: 'inherit' });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally {
  await rm(scratch, { recursive: true, force: true });
}
