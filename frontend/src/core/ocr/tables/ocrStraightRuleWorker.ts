import {collectRasterCellInk,collectOriginalFrameCellInk} from './collectRasterCellInk';
import type {CellInkEvidence} from './cellInk';
import {connectedRuleFrames,reconcileConnectedRuleFrames} from './connectedRuleFrames';
import {boundedRuleAnalysisSize} from './boundedRuleAnalysisSize';
import { partitionRuledComponents,type RuledComponent } from '../../../../packages/table-pro/src/ruledComponents.js';
import type { SourceLine } from '../../../../packages/table-pro/src/reconstruction.js';
import type { PdfRect } from '../types';
import { findStraightRuleBands, hasStraightRuleEvidence, isBoundedStraightRuleGrid, straightRuleAxes, straightRuleLines, MAX_STRAIGHT_RULE_PIXELS } from './ocrStraightRuleGeometry';

interface Request { bytes: Uint8Array; bounds: PdfRect; wholePage?:boolean }
export type StraightRuleResult = { lines: SourceLine[]; tolerance: number; cleanedImage?: Uint8Array<ArrayBuffer>; components?:RuledComponent[]; cellInk?:CellInkEvidence[] };

// The application TypeScript project includes DOM globals; this module runs
// in a dedicated worker and uses the worker's transferable overload.
declare const self: {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage: (result: StraightRuleResult | null, transfer?: Transferable[]) => void;
};

self.onmessage = async ({ data: { bytes, bounds, wholePage } }) => {
  let bitmap: ImageBitmap | undefined;
  let canvas: OffscreenCanvas | undefined;
  let result: StraightRuleResult | null = null;
  try {
    bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
    const size=boundedRuleAnalysisSize(bitmap.width,bitmap.height,MAX_STRAIGHT_RULE_PIXELS,!!wholePage);
    if (size) {
      const {width,height,resampled}=size;
      canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (context) {
        context.fillStyle = '#fff';
        context.fillRect(0, 0, width, height);
        context.drawImage(bitmap, 0, 0,width,height);
        const pixels = context.getImageData(0, 0, width, height).data;
        const tolerance = Math.max(.25, Math.min(Math.min(bounds.width,bounds.height)*.03,
          1.6 * Math.max(bounds.width / width, bounds.height / height)));
        const bands=findStraightRuleBands({width,height,pixels,channels:4});
        const lines=straightRuleLines(bands,width,height,bounds);
        if(wholePage){
          // A small grid within a full page must be judged against its own
          // connected frame, not the page envelope. Reuse Table Pro's physical partition.
          const established=lines.length<=6000?partitionRuledComponents(lines,tolerance).filter(component=>{
            const {x,y}=straightRuleAxes(component.lines,tolerance);
            return isBoundedStraightRuleGrid(component.lines,tolerance)&&hasStraightRuleEvidence(component.lines,x,y,component.region,tolerance);
          }):[];
          // Connected local ink can recover the enclosing table when global
          // straight-run scanning loses rows or weak/slanted outer rules.
          // Map measured axes through the same original raster bounds.
          const sx=bounds.width/width,sy=bounds.height/height;
          const local=connectedRuleFrames({width,height,pixels,channels:4},MAX_STRAIGHT_RULE_PIXELS).map(c=>({
            region:{x:bounds.x+c.region.x*sx,y:bounds.y+c.region.y*sy,width:c.region.width*sx,height:c.region.height*sy},
            lines:c.lines.map(l=>({x1:bounds.x+l.x1*sx,y1:bounds.y+l.y1*sy,x2:bounds.x+l.x2*sx,y2:bounds.y+l.y2*sy}))
          })).filter(c=>{const {x,y}=straightRuleAxes(c.lines,tolerance);return isBoundedStraightRuleGrid(c.lines,tolerance)&&hasStraightRuleEvidence(c.lines,x,y,c.region,tolerance);});
          const {components,recovered}=reconcileConnectedRuleFrames(established,local,tolerance*2);
          if(components.length){
            const cellInk=resampled?collectOriginalFrameCellInk(bitmap,components,bounds,tolerance,MAX_STRAIGHT_RULE_PIXELS):collectRasterCellInk(pixels,width,height,components,bounds,tolerance);
            const supported=components.flatMap(c=>c.lines);
            const equivalent=(a:SourceLine,b:SourceLine)=>Math.max(Math.abs(a.x1-b.x1),Math.abs(a.y1-b.y1),Math.abs(a.x2-b.x2),Math.abs(a.y2-b.y2))<=tolerance;
            // Erase only the observed narrow bands belonging to a corroborated grid.
            for(const [i,b] of bands.entries())if(!recovered&&supported.some(line=>equivalent(line,lines[i]))){
              if(b.horizontal)context.fillRect(b.alongStart,b.acrossStart,b.alongEnd-b.alongStart,b.acrossEnd-b.acrossStart+1);
              else context.fillRect(b.acrossStart,b.alongStart,b.acrossEnd-b.acrossStart+1,b.alongEnd-b.alongStart);
            }
            // Downsampled evidence is mapped to the original pixel bounds, but
            // never send a differently sized raster to the recognition adapter.
            result={lines:supported,tolerance,components,cellInk,...(!resampled&&!recovered?{cleanedImage:new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer())}:{})};
          }
        }else if(isBoundedStraightRuleGrid(lines,tolerance)){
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
