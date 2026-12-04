import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import { createDefaultTesseractWorker, resolveTesseractLanguage, type TesseractWorkerLike } from '../engines/tesseractJsEngine';
import type { OcrPreprocessingOptions } from '../preprocessing/ocrImagePreprocessor';
import { prepareVerifiedTableCell, readVerifiedTableCell } from './verifiedTableCellReading';
import { locateVerifiedTable, rectifyVerifiedTableCell, correctedVerifiedTableCellSource, type VerifiedTableCellSource } from './verifiedTableRaster';
import { VERIFIED_TABLE_MAX_PIXELS, type VerifiedTableCell, type VerifiedTableDraft, type VerifiedTableOptions, type VerifiedTableWorkerMessage } from './verifiedTableTypes';

const BASELINE_BUDGET_MS = 34_000;
const COMPARISON_BUDGET_MS = 18_000;

interface Request extends VerifiedTableOptions {
  bytes: Uint8Array;
  comparePaddle: boolean;
}

async function readTable(bitmap: ImageBitmap, { comparePaddle, cellPreprocessing, languageHints, reread }: Request): Promise<VerifiedTableDraft | null> {
  const detected = locateVerifiedTable(bitmap);
  if (!detected) return null;
  let sources=detected;
  if(reread){
    const source=detected.flat().find(entry=>entry.cell.id===reread.cellId);
    if(!source)return null;
    sources=[[reread.sourceRect?correctedVerifiedTableCellSource(source.cell,reread.sourceRect,bitmap.width,bitmap.height):source]];
  }

  let tesseract: TesseractWorkerLike | undefined;
  const rows: VerifiedTableCell[][] = [];
  const comparisonInputs = new Map<VerifiedTableCell, VerifiedTableCellSource>();
  const deadline = AbortSignal.timeout(BASELINE_BUDGET_MS);
  let recognitionStatus: VerifiedTableDraft['recognitionStatus'] = 'complete';
  try {
    const starter = createDefaultTesseractWorker(resolveTesseractLanguage(languageHints ? [...languageHints] : []));
    tesseract = await raceWithAbort(starter, deadline, 'start table Tesseract', () => {
      void starter.then(worker => worker.terminate()).catch(() => undefined);
    });
    await raceWithAbort(
      tesseract.setParameters?.({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '' }) ?? Promise.resolve(),
      deadline, 'configure table Tesseract',
    );
  } catch {
    recognitionStatus = 'unavailable';
    await tesseract?.terminate().catch(() => undefined);
    tesseract = undefined;
  }

  try {
    for (const sourceRow of sources) {
      const row: VerifiedTableCell[] = [];
      for (const source of sourceRow) {
        let cell = source.cell;
        if (deadline.aborted || !tesseract) {
          if (recognitionStatus === 'complete') recognitionStatus = 'partial';
        } else {
          const input = prepareVerifiedTableCell(rectifyVerifiedTableCell(bitmap, source), cellPreprocessing);
          try {
            cell = await raceWithAbort(readVerifiedTableCell(tesseract, input, cell), deadline, 'read a table cell with Tesseract');
            if (cell.status === 'unread' && input.kind === 'prepared' && !reread?.sourceRect) {
              const inner = prepareVerifiedTableCell(rectifyVerifiedTableCell(bitmap, source, true), cellPreprocessing);
              if (inner.kind === 'prepared') {
                cell = await raceWithAbort(readVerifiedTableCell(tesseract, inner, cell), deadline, 'reread inside thick table rules');
              }
            }
          } catch {
            recognitionStatus = 'partial';
            await tesseract.terminate().catch(() => undefined);
            tesseract = undefined;
          }
        }
        if (comparePaddle) comparisonInputs.set(cell, source);
        row.push(cell);
      }
      rows.push(row);
    }
  } finally {
    await tesseract?.terminate().catch(() => undefined);
  }

  const result: VerifiedTableDraft = { width: bitmap.width, height: bitmap.height, rows, recognitionStatus };
  if (comparePaddle) {
    result.comparisonStatus = await compareTableCells(bitmap, comparisonInputs, cellPreprocessing);
  }
  return result;
}

/** Recreate one identical baseline image at a time so a wide table does not retain per-cell canvases. */
async function compareTableCells(
  bitmap: ImageBitmap,
  comparisonInputs: Map<VerifiedTableCell, VerifiedTableCellSource>,
  cellPreprocessing?: OcrPreprocessingOptions,
): Promise<VerifiedTableDraft['comparisonStatus']> {
  if (comparisonInputs.size === 0) return 'complete';

  const deadline = AbortSignal.timeout(COMPARISON_BUDGET_MS);
  let compared = 0;
  let recognize: typeof import('../verified-table-model/paddleTableRecognizer').recognizePaddleTableCell | undefined;
  try {
    for (const [cell, source] of comparisonInputs) {
      deadline.throwIfAborted();
      const input = prepareVerifiedTableCell(rectifyVerifiedTableCell(bitmap, source), cellPreprocessing);
      if (input.kind !== 'prepared') continue;
      recognize ??= (await raceWithAbort(
        import('../verified-table-model/paddleTableRecognizer'), deadline, 'load the Paddle table model',
      )).recognizePaddleTableCell;
      const read = await raceWithAbort(
        recognize(input.original, deadline), deadline, 'compare a table cell with Paddle',
      );
      cell.paddleText = read ?? '';
      compared++;
    }
  } catch {
    return compared === 0 ? 'unavailable' : 'partial';
  }
  return 'complete';
}

function respond(message: VerifiedTableWorkerMessage): void {
  self.postMessage(message);
}

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(new Blob([new Uint8Array(data.bytes)]));
    if (bitmap.width * bitmap.height > VERIFIED_TABLE_MAX_PIXELS || bitmap.width < 90 || bitmap.height < 65) {
      respond({ kind: 'result', draft: null });
      return;
    }
    respond({ kind: 'result', draft: await readTable(bitmap, data) });
  } catch {
    respond({ kind: 'error', message: 'The table OCR worker could not read this selection.' });
  } finally {
    bitmap?.close();
  }
};
