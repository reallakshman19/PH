import type { OcrEnginePageInput } from '../engines/ocrEngineContract';
import { deskewOcrPage } from './ocrDeskew';

declare const self: {
  onmessage: ((event: MessageEvent<OcrEnginePageInput>) => void) | null;
  postMessage: (result: OcrEnginePageInput | null, transfer?: Transferable[]) => void;
};

self.onmessage = async ({ data }) => {
  const result = await deskewOcrPage(data);
  if (result === data) {
    self.postMessage(null);
    return;
  }
  self.postMessage(result, [result.imageBytes.buffer as ArrayBuffer]);
};
