import { isOperationCancelledError, raceWithAbort, throwIfAborted } from '@/core/cancellation/operationCancellation';
import { prepareOcrPhoto } from '../preprocessing/ocrPhotoClient';
import { mapPhotoRectToSource, type PhotoMesh, type PhotoRegion } from '../preprocessing/ocrPhotoLayout';
import type { OcrEnginePageInput } from './ocrEngineContract';
import type { TesseractImageSource, TesseractRecognizeData, TesseractTextNode, TesseractWorkerLike } from './tesseractJsEngine';

interface PhotoOcrInput {
  page: OcrEnginePageInput;
  image: TesseractImageSource;
  primary: TesseractRecognizeData;
  worker: TesseractWorkerLike;
  signal?: AbortSignal;
  preserveSpaces: boolean;
  collectWords: (data: TesseractRecognizeData) => TesseractTextNode[];
  collectLines: (data: TesseractRecognizeData) => TesseractTextNode[];
}

const confidence = (word: TesseractTextNode) => {
  const value = word.confidence ?? 0;
  return Math.max(0, Math.min(100, value > 1 ? value : value * 100));
};

function getBox(n: TesseractTextNode) {
  const { x0, y0, x1, y1 } = n.bbox ?? {};
  return x0 === undefined || y0 === undefined || x1 === undefined || y1 === undefined
    || ![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0
    ? null : { x0, y0, x1, y1 };
}

function within(n: TesseractTextNode, rect: PhotoRegion) {
  const b = getBox(n);
  if (!b) return false;
  const x = (b.x0 + b.x1) / 2, y = (b.y0 + b.y1) / 2;
  return x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height;
}

function remapNodes<T extends TesseractRecognizeData | TesseractTextNode>(
  data: T, mesh: PhotoMesh, width: number, height: number,
): T {
  const output = { ...data };
  if ('bbox' in data) {
    const b = getBox(data);
    if (b) {
      const r = mapPhotoRectToSource({ left: b.x0, top: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0 },
        mesh, width, height);
      (output as TesseractTextNode).bbox = { x0: r.left, y0: r.top, x1: r.left + r.width, y1: r.top + r.height };
    }
  }
  for (const key of ['blocks', 'paragraphs', 'lines', 'words'] as const) {
    if (data[key]) output[key] = data[key].map(node => remapNodes(node, mesh, width, height));
  }
  return output as T;
}

function combineRegions(input: PhotoOcrInput, parts: { region: PhotoRegion; data: TesseractRecognizeData }[]) {
  const blocks: TesseractTextNode[] = [];
  let group: number | undefined;
  let staged: TesseractTextNode[] = [];
  const flush = () => {
    // Approximate row reading order for side-by-side region fragments. Do
    // not claim editable table cells or attach a guessed question identity.
    staged.sort((a, b) => getBox(a)!.y0 - getBox(b)!.y0);
    const rows: TesseractTextNode[][] = [];
    for (const line of staged) {
      const r = rows.at(-1), b = getBox(line)!;
      const previous = r && getBox(r[0])!;
      if (r && previous && Math.abs(b.y0 - previous.y0) <= Math.min(b.y1 - b.y0, previous.y1 - previous.y0) * .6) r.push(line);
      else rows.push([line]);
    }
    for (const row of rows) {
      row.sort((a, b) => getBox(a)!.x0 - getBox(b)!.x0);
      blocks.push({ lines: row, text: row.map(line => line.text).join(' ') });
    }
    staged = [];
  };
  for (const { region, data } of parts) {
    if (group && group !== region.group) flush();
    group = region.group;
    if (!group) {
      blocks.push(...(data.blocks ?? []));
      continue;
    }
    for (const line of input.collectLines(data)) {
      const words = (line.words ?? []).filter(word => within(word, region));
      if (words.length && getBox(line)) staged.push({ ...line, words, text: words.map(word => word.text).join(' ') });
    }
  }
  flush();
  return { blocks, text: blocks.map(block => block.text).join('\n') };
}

/** More ink is not enough: require higher grounded recognition score and keep
 * most high-confidence source text. Covered but contradictory words are left
 * to normal review rather than synthesized from both passes. */
export function preferPhotoCandidate(primary: TesseractTextNode[], candidate: TesseractTextNode[]): boolean {
  const qualified = (word: TesseractTextNode) => getBox(word) && /[\p{L}\p{N}]/u.test(word.text ?? '');
  const a = primary.filter(qualified), b = candidate.filter(qualified);
  const score = (words: TesseractTextNode[]) => words.reduce((sum, n) => sum + (confidence(n) / 100) ** 2, 0);
  if (b.length < 4 || b.length < .9 * a.length || score(b) <= score(a) * 1.07) return false;
  const key = (n: TesseractTextNode) => n.text?.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}.]/gu, '');
  const anchors = a.filter(n => confidence(n) >= 90 && (key(n)?.length ?? 0) >= 3);
  const byWord = new Map<string | undefined, TesseractTextNode[]>();
  for (const n of b) {
    const token = key(n);
    const values = byWord.get(token) ?? [];
    values.push(n); byWord.set(token, values);
  }
  const recovered = anchors.filter(n => {
    const a = getBox(n)!;
    return byWord.get(key(n))?.some(other => {
      const b = getBox(other)!;
      return Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) >= .4 * Math.min(a.x1 - a.x0, b.x1 - b.x0)
        && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0;
    });
  });
  return recovered.length >= .80 * anchors.length;
}

export async function recognizePhotographedPage(input: PhotoOcrInput): Promise<TesseractRecognizeData> {
  const { page, image, primary, worker, signal } = input;
  if (!page.rasterWidth || !page.rasterHeight || !worker.setParameters) return primary;
  const width = page.rasterWidth, height = page.rasterHeight;
  let best: TesseractRecognizeData = { ...primary, photoLayout: 'original' };
  try {
    const prepared = await prepareOcrPhoto(new Blob([page.imageBytes.slice().buffer]), signal);
    if (!prepared) return primary;
    const read = async (source: TesseractImageSource, region: PhotoRegion) => {
      throwIfAborted(signal, 'recognize photographed page region');
      await raceWithAbort(worker.setParameters!({
        tessedit_pageseg_mode: region.mode, preserve_interword_spaces: input.preserveSpaces ? '1' : '0',
      }), signal, 'configure photographed page recognition');
      const { left, top, height: h, width: w } = region;
      const options = left === 0 && top === 0 && w === width && h === height ? {}
        : { rectangle: { left, top, height: h, width: w } };
      return (await raceWithAbort(worker.recognize(source, options, { blocks: true }),
        signal, 'recognize photographed page region')).data;
    };
    const consider = (candidate: TesseractRecognizeData, kind: 'rectified' | 'regions') => {
      if (preferPhotoCandidate(input.collectWords(best), input.collectWords(candidate))) best = { ...candidate, photoLayout: kind };
    };
    const regions = prepared.original;
    if (regions.length > 1) {
      const parts = [];
      for (const region of regions) {
        const data = await read(image, region);
        // Reject a result with untrustworthy rectangle coordinates. Never
        // place a relative box or a word from the wrong region onto the PDF.
        if (input.collectWords(data).some(word => !within(word, region))) return best;
        parts.push({ region, data });
      }
      consider(combineRegions(input, parts), 'regions');
    }
    if (prepared.rectified) {
      const corrected = await read(prepared.rectified.image, { left: 0, top: 0, width, height, mode: '3' });
      consider(remapNodes(corrected, prepared.rectified.mesh, width, height), 'rectified');
    }
  } catch (error) {
    if (isOperationCancelledError(error)) throw error;
    throwIfAborted(signal, 'recognize photographed page');
  }
  return best;
}
