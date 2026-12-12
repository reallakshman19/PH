export type CellRect={x:number;y:number;width:number;height:number};
export type CellInkEvidence={box:CellRect;kind:'quiet-interior'|'visible-ink'|'uncertain';sampleCount:number;darkCount:number;minGray:number;maxGray:number};
/** Inspect only the measured master-cell interior. Quiet is an advisory
 * observation, not proof of absence of faint print or a verified blank. */
export function inspectCellInk(gray:Uint8Array,width:number,height:number,box:CellRect,inset:number):CellInkEvidence|undefined{
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<2||height<2||gray.length!==width*height||![box.x,box.y,box.width,box.height,inset].every(Number.isFinite)||inset<0||box.width<=0||box.height<=0)return;
 const x0=Math.ceil(box.x)+Math.ceil(inset),y0=Math.ceil(box.y)+Math.ceil(inset),x1=Math.floor(box.x+box.width)-Math.ceil(inset),y1=Math.floor(box.y+box.height)-Math.ceil(inset);
 if(x0<0||y0<0||x1>width||y1>height||x1-x0<4||y1-y0<4)return;
 let minGray=255,maxGray=0,darkCount=0,sampleCount=0;
 for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){const v=gray[y*width+x];minGray=Math.min(minGray,v);maxGray=Math.max(maxGray,v);darkCount+=Number(v<150);sampleCount++;}
 const kind=darkCount>=Math.max(3,sampleCount*.001)?'visible-ink':minGray>=200&&maxGray-minGray<=18?'quiet-interior':'uncertain';
 return {box:{...box},kind,sampleCount,darkCount,minGray,maxGray};
}
