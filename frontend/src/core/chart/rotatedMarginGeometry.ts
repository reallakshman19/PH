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

/** Locate separate horizontal text bands after rotating an axis margin.
 * The boxes describe real pixel support, not expected labels. */
export function marginTextBands(p:{width:number;height:number;data:Uint8ClampedArray}):MarginRect[]{
 const {width:w,height:h,data}=p;
 const dark=(x:number,y:number)=>{const i=(y*w+x)*4;return data[i+3]>32&&Math.max(data[i],data[i+1],data[i+2])<175;};
 const groups:number[][]=[];
 const gap=Math.max(2,Math.round(h*.012));
 for(let y=0;y<h;y++){
  let count=0;for(let x=0;x<w;x++)if(dark(x,y))count++;
  if(count<Math.max(3,w*.025))continue;
  let group=groups.at(-1);if(!group||y-group[group.length-1]>gap){group=[];groups.push(group);}
  group.push(y);
 }
 const bands:MarginRect[]=[];
 for(const group of groups){
  if(group.length<Math.max(3,h*.012))continue;
  const pad=Math.max(2,Math.round(h*.012)),top=Math.max(0,group[0]-pad),bottom=Math.min(h,group[group.length-1]+pad+1);
  let left=w,right=-1;
  for(let y=top;y<bottom;y++)for(let x=0;x<w;x++)if(dark(x,y)){left=Math.min(left,x);right=Math.max(right,x);}
  if(right-left<4)continue;
  left=Math.max(0,left-pad);right=Math.min(w,right+pad+1);
  bands.push({x:left,y:top,width:right-left,height:bottom-top});
 }
 return bands;
}
