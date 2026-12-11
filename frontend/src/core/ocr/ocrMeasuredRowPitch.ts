import type {PdfRect} from '../writer-v2/types';
/** Text-ink rectangles in a captioned inferred grid are not row heights.
 * Use successive row starts only when all rows are measured in one display
 * orientation, disjoint and single-row. Last row retains its measured ink. */
export function measuredBorderlessRowPitch(rows:readonly (readonly PdfRect[])[],heights:Float64Array):void{
 if(rows.length<2||rows.length!==heights.length||rows.some(r=>!r.length))return;
 const bands=rows.map(r=>({top:Math.min(...r.map(b=>b.y)),bottom:Math.max(...r.map(b=>b.y+b.height))}));
 if(bands.some(b=>!Number.isFinite(b.top)||!Number.isFinite(b.bottom)||b.bottom<=b.top))return;
 const descending=bands[1].top<bands[0].top;
 const start=(b:typeof bands[number])=>descending?-b.bottom:b.top;
 const end=(b:typeof bands[number])=>descending?-b.top:b.bottom;
 const pitches=bands.slice(0,-1).map((b,i)=>start(bands[i+1])-start(b));
 if(pitches.some((p,i)=>!Number.isFinite(p)||p<=0||start(bands[i+1])<end(bands[i])||p<heights[i]))return;
 for(let i=0;i<pitches.length;i++)heights[i]=pitches[i];
}
