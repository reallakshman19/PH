import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import { createDefaultTesseractWorker, type TesseractWorkerLike } from '../engines/tesseractJsEngine';
import { prepareVerifiedTableCell, readVerifiedTableCell } from './verifiedTableCellReading';
import { locateVerifiedTable, rectifyVerifiedTableCell, type VerifiedTableCellSource } from './verifiedTableRaster';
import { VERIFIED_TABLE_MAX_PIXELS, type VerifiedTableCell, type VerifiedTableDraft, type VerifiedTableWorkerMessage } from './verifiedTableTypes';

const BASELINE_BUDGET_MS = 34_000;
const COMPARISON_BUDGET_MS = 18_000;

interface Request {
  bytes: Uint8Array;
  comparePaddle: boolean;
}

async function readTable(bitmap: ImageBitmap, comparePaddle: boolean): Promise<VerifiedTableDraft | null> {
  const sources = locateVerifiedTable(bitmap);
  if (!sources) return null;

  let tesseract: TesseractWorkerLike | undefined;
  const rows: VerifiedTableCell[][] = [];
  const comparisonInputs = new Map<VerifiedTableCell, VerifiedTableCellSource>();
  let skippedCells = false;
  let recognitionStatus: VerifiedTableDraft['recognitionStatus'] = 'complete';
  try {
    tesseract = await createDefaultTesseractWorker('eng');
    await tesseract.setParameters?.({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '' });
  } catch {
    recognitionStatus = 'unavailable';
    await tesseract?.terminate().catch(() => undefined);
    tesseract = undefined;
  }

  const deadline = AbortSignal.timeout(BASELINE_BUDGET_MS);
  try {
    for (const sourceRow of sources) {
      const row: VerifiedTableCell[] = [];
      for (const source of sourceRow) {
        if (deadline.aborted || !tesseract) {
          skippedCells = true;
          row.push(source.cell);
          if (recognitionStatus === 'complete') recognitionStatus = 'partial';
          continue;
        }

        const input = prepareVerifiedTableCell(rectifyVerifiedTableCell(bitmap, source));
        let cell = source.cell;
        try {
          cell = await raceWithAbort(readVerifiedTableCell(tesseract, input, cell), deadline, 'read a table cell with Tesseract');
        } catch {
          recognitionStatus = 'partial';
          await tesseract.terminate().catch(() => undefined);
          tesseract = undefined;
        }
        if (comparePaddle && input.kind === 'prepared') comparisonInputs.set(cell, source);
        row.push(cell);
      }
      rows.push(row);
    }
  } finally {
    await tesseract?.terminate().catch(() => undefined);
  }

  const result: VerifiedTableDraft = { width: bitmap.width, height: bitmap.height, rows, recognitionStatus };
  if (comparePaddle) {
    const comparisonStatus = await compareTableCells(bitmap, comparisonInputs);
    if (comparisonStatus === 'complete' && skippedCells) {
      result.comparisonStatus = comparisonInputs.size > 0 ? 'partial' : 'unavailable';
    } else {
      result.comparisonStatus = comparisonStatus;
    }
  }
  return result;
}

/** Recreate one identical baseline image at a time so a wide table does not retain per-cell canvases. */
async function compareTableCells(
  bitmap: ImageBitmap,
  comparisonInputs: Map<VerifiedTableCell, VerifiedTableCellSource>,
): Promise<VerifiedTableDraft['comparisonStatus']> {
  if (comparisonInputs.size === 0) return 'complete';

  const deadline = AbortSignal.timeout(COMPARISON_BUDGET_MS);
  let compared = 0;
  try {
    const { recognizePaddleTableCell } = await raceWithAbort(
      import('../verified-table-model/paddleTableRecognizer'), deadline, 'load the Paddle table model',
    );
    for (const [cell, source] of comparisonInputs) {
      deadline.throwIfAborted();
      const input = prepareVerifiedTableCell(rectifyVerifiedTableCell(bitmap, source));
      if (input.kind !== 'prepared') continue;
      const read = await raceWithAbort(
        recognizePaddleTableCell(input.original, deadline), deadline, 'compare a table cell with Paddle',
      );
      cell.paddleText = read ?? '';
      compared++;
    }
  } catch {
    return compared === 0 ? 'unavailable' : 'partial';
  }
  return compared === comparisonInputs.size ? 'complete' : 'partial';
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
    respond({ kind: 'result', draft: await readTable(bitmap, data.comparePaddle) });
  } catch {
    respond({ kind: 'error', message: 'The table OCR worker could not read this selection.' });
  } finally {
    bitmap?.close();
  }
};
