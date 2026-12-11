import type { PdfRect } from '../types';
import type { OcrLineReadingPair } from './compareOcrLineReadings';
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
/** Retry the observed physical line, not a fabricated pixel location.
 * Both recognizer envelopes contribute; the selected area is respected. */
export function reviewLineCrop(pair:OcrLineReadingPair,within?:PdfRect):PdfRect|undefined{
 const a=pair.primary.bbox,b=pair.alternate.bbox;
 if(!valid(a)||!valid(b)||within&&!valid(within))return;
 if(Math.min(a.x+a.width,b.x+b.width)<=Math.max(a.x,b.x)||
    Math.min(a.y+a.height,b.y+b.height)<=Math.max(a.y,b.y))return;
 const x=Math.max(Math.min(a.x,b.x),within?.x??-Infinity);
 const y=Math.max(Math.min(a.y,b.y),within?.y??-Infinity);
 const right=Math.min(Math.max(a.x+a.width,b.x+b.width),within?within.x+within.width:Infinity);
 const top=Math.min(Math.max(a.y+a.height,b.y+b.height),within?within.y+within.height:Infinity);
 const rect={x,y,width:right-x,height:top-y};
 return valid(rect)?rect:undefined;
}
