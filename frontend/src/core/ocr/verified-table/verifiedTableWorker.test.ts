import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerifiedTableWorkerMessage } from './verifiedTableTypes';

const { startTesseract, locateGrid, rectify, prepare, readCell, readPaddle, correctedSource } = vi.hoisted(() => ({
  startTesseract: vi.fn(), locateGrid: vi.fn(), rectify: vi.fn(), prepare: vi.fn(),
  readCell: vi.fn(), readPaddle: vi.fn(), correctedSource:vi.fn(),
}));

vi.mock('../engines/tesseractJsEngine', async importOriginal => ({
  ...await importOriginal<typeof import('../engines/tesseractJsEngine')>(),
  createDefaultTesseractWorker: startTesseract,
}));
vi.mock('./verifiedTableRaster', () => ({ locateVerifiedTable: locateGrid, rectifyVerifiedTableCell: rectify, correctedVerifiedTableCellSource:correctedSource }));
vi.mock('./verifiedTableCellReading', () => ({ prepareVerifiedTableCell: prepare, readVerifiedTableCell: readCell }));
vi.mock('../verified-table-model/paddleTableRecognizer', () => ({ recognizePaddleTableCell: readPaddle }));

describe('requested ruled-table Paddle comparison', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    { languageHints: undefined, language: 'eng' },
    { languageHints: ['eng', 'ara'], language: 'eng+ara' },
  ])('attempts an independent raw-cell comparison after $language baseline startup fails', async ({ languageHints, language }) => {
    const postMessage = vi.fn<(event: VerifiedTableWorkerMessage) => void>();
    const scope = { postMessage, onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined };
    vi.stubGlobal('self', scope);
    const bitmap = { width: 400, height: 300, close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
    const cell = { id: 'r1c1', text: '', status: 'unread', sourceRect: { x: 25, y: 30, width: 100, height: 60 } };
    const source = { cell };
    locateGrid.mockReturnValue([[source]]);
    startTesseract.mockRejectedValue(new Error('Baseline unavailable'));
    const original = { id: 'raw-crop' };
    const treated = { id: 'treated-crop' };
    rectify.mockReturnValue('rectified-cell');
    prepare.mockReturnValue({ kind: 'prepared', original, cleaned: treated });
    readPaddle.mockResolvedValue('8.00 V');

    await import('./verifiedTableWorker');
    const cellPreprocessing = { mode: 'contrast' };
    await scope.onmessage?.(new MessageEvent('message', {
      data: { bytes: Uint8Array.of(1), comparePaddle: true, cellPreprocessing, languageHints },
    }));

    expect(locateGrid).toHaveBeenCalledWith(bitmap);
    expect(startTesseract).toHaveBeenCalledWith(language);
    expect(readCell).not.toHaveBeenCalled();
    expect(rectify).toHaveBeenCalledWith(bitmap, source);
    expect(prepare).toHaveBeenCalledWith('rectified-cell', cellPreprocessing);
    expect(readPaddle).toHaveBeenCalledWith(original, expect.any(AbortSignal));
    expect(postMessage).toHaveBeenCalledWith({
      kind: 'result',
      draft: {
        width: 400, height: 300, recognitionStatus: 'unavailable', comparisonStatus: 'complete',
        rows: [[{ id: 'r1c1', sourceRect: cell.sourceRect, text: '', status: 'unread', paddleText: '8.00 V' }]],
      },
    });
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
  it('retries only unread ink inside thicker rules without changing source bounds', async () => {
    const postMessage = vi.fn();
    const scope = { postMessage, onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined };
    vi.stubGlobal('self', scope);
    const bitmap = { width: 400, height: 300, close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
    const rect = { x: 40, y: 40, width: 80, height: 30 };
    const missed = { cell: { id: 'missed', status: 'unread', text: '', sourceRect: rect } };
    const ordinary = { cell: { ...missed.cell, id: 'ordinary' } };
    const blank = { cell: { ...missed.cell, id: 'blank' } };
    locateGrid.mockReturnValue([[missed, ordinary, blank]]);
    startTesseract.mockResolvedValue({ terminate: vi.fn().mockResolvedValue(undefined) });
    rectify.mockReturnValueOnce('normal').mockReturnValueOnce('inside')
      .mockReturnValueOnce('good').mockReturnValueOnce('blank');
    prepare.mockImplementation((crop: string) => ({ kind: crop === 'blank' ? 'blank' : 'prepared', crop }));
    readCell.mockResolvedValueOnce(missed.cell)
      .mockResolvedValueOnce({ ...missed.cell, status: 'candidate', text: '42' })
      .mockResolvedValueOnce({ ...ordinary.cell, status: 'candidate', text: '18.5' })
      .mockResolvedValueOnce({ ...blank.cell, status: 'blank' });
    await import('./verifiedTableWorker');
    await scope.onmessage?.(new MessageEvent('message', {
      data: { bytes: Uint8Array.of(1), comparePaddle: false },
    }));
    expect(rectify.mock.calls).toEqual([[bitmap, missed], [bitmap, missed, true], [bitmap, ordinary], [bitmap, blank]]);
    const rows = postMessage.mock.lastCall?.[0].draft.rows;
    expect(rows[0].map(({ text, status, sourceRect }: { text: string; status: string; sourceRect: typeof rect }) =>
      ({ text, status, sourceRect }))).toEqual([
      { text: '42', status: 'candidate', sourceRect: rect },
      { text: '18.5', status: 'candidate', sourceRect: rect },
      { text: '', status: 'blank', sourceRect: rect },
    ]);
  });

  it('rereads only the selected cell using the existing worker and corrected source crop',async()=>{
    const postMessage=vi.fn();
    const scope={postMessage,onmessage:undefined as ((event:MessageEvent)=>Promise<void>)|undefined};
    vi.stubGlobal('self',scope);
    const bitmap={width:400,height:300,close:vi.fn()};
    vi.stubGlobal('createImageBitmap',vi.fn().mockResolvedValue(bitmap));
    const first={cell:{id:'a',text:'old',status:'candidate',sourceRect:{x:5,y:5,width:80,height:30}}};
    const second={cell:{id:'b',text:'old-b',status:'candidate',sourceRect:{x:90,y:5,width:80,height:30}}};
    const crop={x:91,y:6,width:78,height:28};
    const corrected={cell:{...second.cell,text:'',status:'unread',sourceRect:crop}};
    locateGrid.mockReturnValue([[first,second]]);
    correctedSource.mockReturnValue(corrected);
    const worker={terminate:vi.fn().mockResolvedValue(undefined),setParameters:vi.fn().mockResolvedValue(undefined)};
    startTesseract.mockResolvedValue(worker);
    rectify.mockReturnValue('corrected-cell');
    prepare.mockReturnValue({kind:'prepared'});
    readCell.mockResolvedValue({...corrected.cell,text:'new-b',status:'candidate'});
    await import('./verifiedTableWorker');
    await scope.onmessage?.(new MessageEvent('message',{data:{bytes:Uint8Array.of(1),comparePaddle:false,reread:{cellId:'b',sourceRect:crop}}}));
    expect(correctedSource).toHaveBeenCalledWith(second.cell,crop,400,300);
    expect(readCell).toHaveBeenCalledTimes(1);
    expect(rectify).toHaveBeenCalledWith(bitmap,corrected);
    expect(postMessage).toHaveBeenCalledWith({kind:'result',draft:{width:400,height:300,recognitionStatus:'complete',rows:[[{...corrected.cell,text:'new-b',status:'candidate'}]]}});
    expect(first.cell.text).toBe('old');expect(second.cell.text).toBe('old-b');
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
});
