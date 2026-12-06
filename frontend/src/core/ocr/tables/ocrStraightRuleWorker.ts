import type { SourceLine } from '../../../../packages/table-pro/src/reconstruction.js';
import type { PdfRect } from '../types';
import { findStraightRuleBands, hasStraightRuleEvidence, isBoundedStraightRuleGrid, straightRuleAxes, straightRuleLines, MAX_STRAIGHT_RULE_PIXELS } from './ocrStraightRuleGeometry';

interface Request { bytes: Uint8Array; bounds: PdfRect }
export type StraightRuleResult = { lines: SourceLine[]; tolerance: number; cleanedImage?: Uint8Array<ArrayBuffer> };

// The application TypeScript project includes DOM globals; this module runs
// in a dedicated worker and uses the worker's transferable overload.
declare const self: {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage: (result: StraightRuleResult | null, transfer?: Transferable[]) => void;
};

self.onmessage = async ({ data: { bytes, bounds } }) => {
  let bitmap: ImageBitmap | undefined;
  let canvas: OffscreenCanvas | undefined;
  let result: StraightRuleResult | null = null;
  try {
    bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
    const { width, height } = bitmap;
    if (width * height <= MAX_STRAIGHT_RULE_PIXELS && width >= 2 && height >= 2) {
      canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (context) {
        context.fillStyle = '#fff';
        context.fillRect(0, 0, width, height);
        context.drawImage(bitmap, 0, 0);
        const pixels = context.getImageData(0, 0, width, height).data;
        const tolerance = Math.max(.25, Math.min(Math.min(bounds.width,bounds.height)*.03,
          1.6 * Math.max(bounds.width / width, bounds.height / height)));
        const bands=findStraightRuleBands({width,height,pixels,channels:4});
        const lines=straightRuleLines(bands,width,height,bounds);
        if(isBoundedStraightRuleGrid(lines,tolerance)){
          const {x,y}=straightRuleAxes(lines,tolerance);
          if(hasStraightRuleEvidence(lines,x,y,bounds,tolerance)){
            // Rule-only mask on a disposable OCR raster. Do not erase nearby
            // cells, change geometry, or replace the original shown to users.
            for(const b of bands){
              if(b.horizontal)context.fillRect(b.alongStart,b.acrossStart,b.alongEnd-b.alongStart,b.acrossEnd-b.acrossStart+1);
              else context.fillRect(b.acrossStart,b.alongStart,b.acrossEnd-b.acrossStart+1,b.alongEnd-b.alongStart);
            }
            const cleanedImage=new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer());
            result={ lines,tolerance,cleanedImage };
          }
        }
      }
    }
  } catch { /* Ordinary OCR words remain available if rules could not be read. */ }
  finally {
    bitmap?.close();
    if (canvas) canvas.width = canvas.height = 0;
  }
  if(result?.cleanedImage)self.postMessage(result,[result.cleanedImage.buffer]);
  else self.postMessage(result);
};
