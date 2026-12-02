import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const manifest = JSON.parse(await readFile(new URL('paddleTableAssets.json', import.meta.url), 'utf8'));
const directory = new URL('../../../../public/' + manifest.directory + '/', import.meta.url);
const entries = [manifest.model, manifest.vocabulary, manifest.license];

function matches(entry, bytes) {
  return bytes.length === entry.bytes
    && createHash('sha256').update(bytes).digest('hex') === entry.sha256;
}

const inputs = await Promise.all(entries.map(async (entry) => {
  const file = new URL(entry.file, directory);
  const cached = await readFile(file).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (cached && matches(entry, cached)) return null;

  const response = await fetch(entry.url, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error('Unable to download ' + entry.file + ' (' + response.status + ').');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!matches(entry, bytes)) throw new Error('Checksum mismatch for ' + entry.file + '.');
  return { file, bytes };
}));

await mkdir(directory, { recursive: true });
for (const input of inputs) {
  if (input) await writeFile(input.file, input.bytes);
}
process.stdout.write('Verified PaddleOCR comparison assets at ' + fileURLToPath(directory) + '\n');
