import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const dist = resolve(process.argv[2] ?? 'dist');
const owner = process.env.GITHUB_REPOSITORY_OWNER?.toLowerCase();
const mount = process.argv[3] ?? '/Pdf-Hub/';
const textFile = /\.(?:css|html|js|mjs|json|svg|txt|webmanifest|xml)$/i;
const decodeAsciiEscapes = (text) => text.replace(/%(\p{ASCII_Hex_Digit}{2})/gu, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
const failures = [];
let files = 0;

function inspect(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) {
      inspect(path);
    } else if (item.isFile()) {
      const name = relative(dist, path);
      files++;
      if (/\.map$/i.test(item.name)) failures.push(name + ': public source map');
      if (owner && decodeAsciiEscapes(item.name).toLowerCase().includes(owner)) failures.push(name + ': owner name in filename');
      if (!textFile.test(item.name)) continue;
      const raw = readFileSync(path, 'utf8');
      const decoded = decodeAsciiEscapes(raw);
      if (owner && decoded.toLowerCase().includes(owner)) failures.push(name + ': owner name in public content');
      if (mount === '/' && /\/pdf-hub\//i.test(decoded)) failures.push(name + ': legacy host mount in root build');
      if (/^\s*\/\/[#@]\s*sourceMappingURL\s*=|\/\*[#@]\s*sourceMappingURL\s*=/m.test(raw)) {
        failures.push(name + ': public source map directive');
      }
    }
  }
}

inspect(dist);
if (failures.length) throw new Error(failures.join('\n'));
console.log('Verified fresh public DocSpace output: ' + files + ' files at ' + mount);
