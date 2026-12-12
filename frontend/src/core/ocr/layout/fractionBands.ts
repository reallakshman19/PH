export type PixelRect={x:number;y:number;width:number;height:number};
export interface FractionLine {text:string;box:PixelRect;sourceIndex?:number}
export interface FractionBands {line:FractionLine;rule:PixelRect;numerator:PixelRect;denominator:PixelRect}
const right=(r:PixelRect)=>r.x+r.width,bottom=(r:PixelRect)=>r.y+r.height;
const overlap=(a:PixelRect,b:PixelRect)=>a.x<right(b)&&right(a)>b.x&&a.y<bottom(b)&&bottom(a)>b.y;
/** Locate a witnessed horizontal rule between distinct compact ink bands.
 * Only compact relation-bearing OCR lines are inspected. Rules that overlap
 * physical tables, touch another ink band or have competing bars are not
 * treated as fractions. No glyph identities are inferred. */
export function measureFractionBands(gray:Uint8Array,width:number,height:number,lines:readonly FractionLine[],tables:readonly PixelRect[]):FractionBands[]{
 if(gray.length!==width*height)return [];
 return measureFractionBandsFromRegions(width,height,lines,tables,box=>{
  const out=new Uint8Array(box.width*box.height);
  for(let y=0;y<box.height;y++)out.set(gray.subarray((y+box.y)*width+box.x,(y+box.y)*width+box.x+box.width),y*box.width);
  return out;
 });
}
/** Measure only candidate ink windows at native raster resolution, retaining
 * page-wide geometry and the same recognition/ownership constraints. */
export function measureFractionBandsFromRegions(width:number,height:number,lines:readonly FractionLine[],tables:readonly PixelRect[],sample:(box:PixelRect)=>Uint8Array|undefined):FractionBands[]{
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1)return [];
 const valid=(b:PixelRect)=>[b.x,b.y,b.width,b.height].every(Number.isFinite)&&b.width>0&&b.height>0&&b.x>=0&&b.y>=0&&right(b)<=width&&bottom(b)<=height;
 const broad=lines.filter(l=>valid(l.box)&&l.text.split(/\s+/u).length>=7&&l.box.width>width*.20).map(l=>l.box.height).sort((a,b)=>a-b);
 if(broad.length<4)return [];
 const pitch=broad[Math.floor(broad.length/2)],minRun=Math.max(8,Math.ceil(.65*pitch)),minBand=Math.max(3,Math.ceil(.27*pitch));
 const result:FractionBands[]=[];
 for(const line of lines){
  const b=line.box;if(!valid(b)||!/[=≈≠≤≥∝]/u.test(line.text)||line.text.length>48||b.width>width*.32||b.height>pitch*4||tables.some(t=>overlap(t,b)))continue;
  const pad=Math.ceil(pitch*.35);
  const x0=Math.ceil(b.x),x1=Math.floor(right(b)),y0=Math.max(0,Math.ceil(b.y)-pad),y1=Math.min(height,Math.floor(bottom(b))+pad);
  if(lines.some(l=>l!==line&&overlap(l.box,{x:x0,y:y0,width:x1-x0,height:y1-y0})&&l.box.y>=bottom(b)))continue;
  const window={x:x0,y:y0,width:x1-x0,height:y1-y0};
  if(window.width<=0||window.height<=0)continue;
  const ink=sample(window);if(!ink||ink.length!==window.width*window.height)continue;
  const grayAt=(x:number,y:number)=>ink[(y-y0)*window.width+x-x0];
  const runs:{x:number;end:number;y:number}[]=[];
  for(let y=y0+minBand;y<y1-minBand;y++)for(let x=x0;x<x1;){if(grayAt(x,y)>=150){x++;continue;}const start=x;while(x<x1&&grayAt(x,y)<150)x++;if(x-start>=minRun)runs.push({x:start,end:x,y});}
  // Adjacent rows of the same observed stroke belong to a single rule.
  const strokes:typeof runs[]=[];for(const run of runs){const matches=strokes.filter(s=>s.some(r=>run.y-r.y===1&&Math.min(r.end,run.end)-Math.max(r.x,run.x)>=.7*Math.min(r.end-r.x,run.end-run.x)));if(matches.length===1)matches[0].push(run);else strokes.push([run]);}
  const local:FractionBands[]=[];
  for(const stroke of strokes){const longest=stroke.reduce((a,r)=>r.end-r.x>a.end-a.x?r:a),x=longest.x,end=longest.end,top=stroke[0].y,bt=stroke.at(-1)!.y+1;if(bt-top>Math.max(2,.16*pitch))continue;
   const band=(from:number,to:number):PixelRect|undefined=>{let xx=end,yy=to,rr=x,bb=from,n=0;for(let y=from;y<to;y++)for(let i=x;i<end;i++)if(grayAt(i,y)<150){xx=Math.min(xx,i);yy=Math.min(yy,y);rr=Math.max(rr,i+1);bb=Math.max(bb,y+1);n++;}if(bb-yy<minBand||rr-xx<minBand||n<minBand*minBand||rr-xx>(end-x))return;return {x:xx,y:yy,width:rr-xx,height:bb-yy};};
   const numerator=band(y0,top-1),denominator=band(bt+1,y1);if(!numerator||!denominator||bottom(numerator)>=top||denominator.y<bt)continue;
   const center=(x+end)/2;if(Math.abs(numerator.x+numerator.width/2-center)>(end-x)*.30||Math.abs(denominator.x+denominator.width/2-center)>(end-x)*.30)continue;
   local.push({line,rule:{x,y:top,width:end-x,height:bt-top},numerator,denominator});
  }
  // Multiple candidate runs belonging to one broken or antialiased bar
  // must support the same two bands; use the longest observed rule.
  if(local.length){local.sort((a,b)=>b.rule.width-a.rule.width);const first=local[0];if(local.every(v=>Math.abs(v.rule.y-first.rule.y)<=Math.max(2,.12*pitch)&&overlap(v.numerator,first.numerator)&&overlap(v.denominator,first.denominator)))result.push(first); }
 }
 return result;
}
