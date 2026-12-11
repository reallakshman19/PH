/** A second segmentation may recover omitted regions, but a score alone
 * cannot justify losing positioned readings or changing engineering literals. */
interface Reading {text?:string;bbox?:{x0?:number;y0?:number;x1?:number;y1?:number}}
interface Box {x0:number;y0:number;x1:number;y1:number}
function box(word:Reading):Box|undefined{
 const b=word.bbox;if(!b)return;
 const {x0,y0,x1,y1}=b;
 if(typeof x0!=='number'||typeof y0!=='number'||typeof x1!=='number'||typeof y1!=='number'||![x0,y0,x1,y1].every(Number.isFinite)||x1<=x0||y1<=y0)return;
 return {x0,y0,x1,y1};
}
const literal=(s:string)=>/[\p{N}\p{Sm}\p{Sc}\p{Script=Greek}Øø°µμ]/u.test(s);
const text=(w:Reading)=>w.text?.normalize('NFC').trim()??'';
const mid=(b:Box)=>(b.y0+b.y1)/2;
const area=(b:Box)=>(b.x1-b.x0)*(b.y1-b.y0);
const overlap=(a:Box,b:Box)=>Math.max(0,Math.min(a.x1,b.x1)-Math.max(a.x0,b.x0))*Math.max(0,Math.min(a.y1,b.y1)-Math.max(a.y0,b.y0));

/** Two independently separated horizontal text bands support sparse layout
 * rather than assuming one uniform block. Gaps are relative to ink height. */
export function hasSeparatedRecognitionLanes(words:readonly Reading[]):boolean{
 const boxes=words.flatMap(w=>{const b=box(w);return b?[b]:[];}).sort((a,b)=>mid(a)-mid(b));
 const rows:Box[][]=[];
 for(const b of boxes){const row=rows.at(-1),a=row?.[0];if(a&&Math.abs(mid(a)-mid(b))<=.5*Math.min(a.y1-a.y0,b.y1-b.y0))row!.push(b);else rows.push([b]);}
 // Require corroboration in different rows, not two gaps in one row.
 const byRow=rows.map(row=>{const a=row.slice().sort((x,y)=>x.x0-y.x0);let edge=a[0].x1;return a.slice(1).flatMap(b=>{const lo=edge;edge=Math.max(edge,b.x1);return b.x0-lo>=2*(b.y1-b.y0)?[{lo,hi:b.x0}]:[];});});
 for(let i=1;i<byRow.length;i++)if(byRow[i-1].some(a=>byRow[i].some(b=>Math.max(a.lo,b.lo)<Math.min(a.hi,b.hi))))return true;
 return false;
}

/** Preserve each located primary word at one unambiguous alternate position.
 * Literal contrasts remain in the primary result for existing explicit review.
 * Text-only legacy responses retain the old prose policy, not guessed boxes. */
export function preservesRecognitionEvidence(primary:readonly Reading[],alternate:readonly Reading[]):boolean{
 const a=primary.filter(w=>text(w)),b=alternate.filter(w=>text(w));
 const located=a.map(w=>({w,b:box(w)}));
 const candidate=b.map(w=>({w,b:box(w)}));
 // Unlocated literals cannot establish physical association; do not replace them.
 if(located.some(p=>!p.b&&literal(text(p.w))))return false;
 const known=located.flatMap(p=>p.b?[{w:p.w,b:p.b}]:[]);
 if(!known.length)return true;
 const valid=candidate.flatMap(p=>p.b?[{w:p.w,b:p.b}]:[]);
 if(valid.length<known.length)return false;
 // Y-index limits comparisons to nearby physical bands without assuming a page DPI.
 const h=known.map(p=>p.b.y1-p.b.y0).sort((x,y)=>x-y)[Math.floor(known.length/2)];
 const step=Math.max(1,h*4),bins=new Map<number,number[]>(),wide:number[]=[];
 for(const [i,p] of valid.entries()){
  const lo=Math.floor(p.b.y0/step),hi=Math.floor(p.b.y1/step);if(hi-lo>64){wide.push(i);continue;}
  for(let k=lo;k<=hi;k++){const ids=bins.get(k)??[];ids.push(i);bins.set(k,ids);}
 }
 const used=new Set<number>();
 for(const p of known){
  const lo=Math.floor(p.b.y0/step),hi=Math.floor(p.b.y1/step),ids=new Set(wide);
  if(hi-lo>64)valid.forEach((_,i)=>ids.add(i));else for(let k=lo;k<=hi;k++)for(const i of bins.get(k)??[])ids.add(i);
  const matches=[...ids].filter(i=>overlap(p.b,valid[i].b)>=.5*Math.max(area(p.b),area(valid[i].b)));
  if(matches.length!==1||used.has(matches[0]))return false;
  const i=matches[0],t=text(p.w),u=text(valid[i].w);
  if((literal(t)||literal(u))&&t!==u)return false;
  used.add(i);
 }
 return true;
}

/** Optional rule-cleaned read: additive measured evidence only. No alternate
 * can replace an unchanged complete reading just because it scores higher. */
export function chooseRuleRecoveryReading(primary:readonly Reading[],alternate:readonly Reading[],primaryConfidence:number,alternateConfidence:number):boolean{
 const a=primary.filter(w=>text(w)),b=alternate.filter(w=>text(w));
 if(b.length<=a.length||![primaryConfidence,alternateConfidence].every(Number.isFinite)||!preservesRecognitionEvidence(a,b))return false;
 const positions=new Set<string>();
 for(const w of b){const p=box(w);if(!p)return false;const key=[p.x0,p.y0,p.x1,p.y1].join(':');if(positions.has(key))return false;positions.add(key);}
 return alternateConfidence*Math.log2(b.length+1)>primaryConfidence*Math.log2(a.length+1);
}
