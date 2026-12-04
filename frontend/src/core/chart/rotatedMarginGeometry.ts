import type { Label } from './autoCalibration';
import type { Plot } from './rasterChart';

export type MarginRect={x:number;y:number;width:number;height:number};
export type QuarterTurn='cw'|'ccw';
/** Inverse of the crop+rotation used for the isolated OCR image.
 * Inputs are top-origin pixel positions in the rotated image. */
export function unrotateMarginPoint(rect:MarginRect,turn:QuarterTurn,x:number,y:number,scale:number,sourceWidth:number,sourceHeight:number){
 const u=turn==='cw'?y/scale:rect.width-y/scale;
 const v=turn==='cw'?rect.height-x/scale:x/scale;
 return {x:(rect.x+u)/sourceWidth,y:(rect.y+v)/sourceHeight};
}
export function leftAxisMargin(plot:Plot,width:number,height:number):MarginRect|null{
 const x=Math.max(0,Math.floor((plot.left-.23)*width)),right=Math.min(width,Math.floor((plot.left-.008)*width));
 const y=Math.max(0,Math.floor(plot.top*height)),bottom=Math.min(height,Math.ceil(plot.bottom*height));
 return right-x>=4&&bottom-y>=8?{x,y,width:right-x,height:bottom-y}:null;
}
/** Retain only complete recognized scale words. Do not infer a multiplier
 * from partial OCR, axis title, units, or numerical range. */
export function isScaleWord(label:Label):boolean{
 return /^(thousands?|millions?|billions?)$/i.test(label.text.trim());
}
