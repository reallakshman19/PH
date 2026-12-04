import {occupancy,type Table,type Cell,type CellSide,type BorderStyle} from './core.js';
import {runsFor,type TextRun} from './content.js';
import {layout,type Layout} from './layout.js';
export interface FontMetrics {width(text:string,run:TextRun):number}
export interface LinePart {run:TextRun; x:number; width:number; size:number}
export interface TextLine {parts:LinePart[]; y:number; height:number; width:number}
export interface CellFlow {id:string; lines:TextLine[]; height:number; intrinsic:number}
export interface BorderEdge {x1:number;y1:number;x2:number;y2:number;width:number;color:string;style?:BorderStyle}
export interface DocumentLayout extends Layout {flows:Record<string,CellFlow>;edges:BorderEdge[];headerHeight:number;headerRows:number;warnings:string[]}
export interface PageSlice {page:number;start:number;end:number;headerHeight:number;height:number;split:boolean}
export interface PaginatedTable {pages:PageSlice[];warnings:string[]}
export const defaultMetrics:FontMetrics={width:(s,r)=>Array.from(s).length*(r.size??14)*(r.script&&r.script!=='normal'?.72:1)*.56};
const PAD=7;
const paddingOf=(c:Cell)=>Number.isFinite(c.style?.padding)?Math.max(0,c.style!.padding!):PAD;
const sizeOf=(r:TextRun)=>(r.size??14)*(r.script&&r.script!=='normal'?.72:1);
/** Browser and export use the same line geometry. Explicit newlines and all whitespace are retained. */
export function flowCell(cell:Cell,width:number,metrics:FontMetrics=defaultMetrics):CellFlow {
 const runs=runsFor(cell.text,cell.runs).map(r=>({bold:cell.style?.bold??false,...cell.style?.textStyle,...r}));
 const pad=paddingOf(cell);const lines:TextLine[]=[];let parts:LinePart[]=[],x=0,y=pad,h=18,intrinsic=0,natural=0;
 const limit=Math.max(1,width-pad*2);const measure=(s:string,r:TextRun)=>{const n=metrics.width(s,r);return Number.isFinite(n)&&n>=0?n:defaultMetrics.width(s,r);};
 const flush=()=>{lines.push({parts,y,height:h,width:x});y+=h;parts=[];x=0;h=18;};
 const append=(s:string,r:TextRun,w:number)=>{parts.push({run:{...r,text:s},x,width:w,size:sizeOf(r)});x+=w;h=Math.max(h,(r.size??14)*1.35);};
 for(const run of runs){for(const token of run.text.match(/\n|[^\S\n]+|[^\s]+/gu)??[]){if(token==='\n'){intrinsic=Math.max(intrinsic,natural);natural=0;flush();continue;}const w=measure(token,run);natural+=w;if(x>0&&x+w>limit)flush();if(w<=limit){append(token,run,w);continue;} // long unbroken tokens: split at grapheme boundaries
 const seg=new Intl.Segmenter(undefined,{granularity:'grapheme'});for(const {segment:g} of seg.segment(token)){const gw=measure(g,run);if(x>0&&x+gw>limit)flush();append(g,run,gw);}}}
 intrinsic=Math.max(intrinsic,natural);flush();return {id:cell.id,lines,height:y+pad,intrinsic:intrinsic+2*pad};
}
const prefix=(a:number[])=>{const p=[0];for(const v of a)p.push(p.at(-1)!+v);return p;};
/** Each shared logical edge is emitted once; merged internal edges vanish. */
export function resolveBorders(t:Table,l:Layout):BorderEdge[]{
 const {grid}=occupancy(t),x=prefix(l.widths),y=prefix(l.heights),out:BorderEdge[]=[];
 const pick=(a:string|null,as:CellSide,b:string|null,bs:CellSide)=>{const choices=([[a,as],[b,bs]] as [string|null,CellSide][]).filter(([id])=>id!==null).map(([id,side])=>{const s=t.cells[id!].style,e=s?.borders?.[side]??s?.border;return e&&Number.isFinite(e.width)&&typeof e.color==='string'?{width:e.style==='none'?0:Math.max(0,e.width),color:e.color,style:e.style??'single',explicit:true}:{width:1,color:'#aeb7c0',style:'single' as const,explicit:false};});return choices.sort((a,b)=>Number(b.explicit)-Number(a.explicit)||b.width-a.width||a.style.localeCompare(b.style)||a.color.localeCompare(b.color))[0];};
 const add=(a:string|null,as:CellSide,b:string|null,bs:CellSide,x1:number,y1:number,x2:number,y2:number)=>{if(a===b)return;const p=pick(a,as,b,bs);if(p&&p.width>0)out.push({x1,y1,x2,y2,width:p.width,color:p.color,style:p.style});};
 for(let r=0;r<=t.rows.length;r++)for(let c=0;c<t.columns.length;c++)add(r?grid[r-1][c]:null,'bottom',r<t.rows.length?grid[r][c]:null,'top',x[c],y[r],x[c+1],y[r]);
 for(let c=0;c<=t.columns.length;c++)for(let r=0;r<t.rows.length;r++)add(c?grid[r][c-1]:null,'right',c<t.columns.length?grid[r][c]:null,'left',x[c],y[r],x[c],y[r+1]);return out;
}
export function documentLayout(t:Table,options:{width?:number;mode?:'page'|'content'|'fixed';metrics?:FontMetrics}={}):DocumentLayout{
 const metrics=options.metrics??defaultMetrics,warnings:string[]=[];let input=t;const mode=options.mode??'fixed';
 if(mode==='content'||mode==='page'){const widths=t.columns.map(c=>Math.max(24,c.width??24));const {bounds}=occupancy(t);for(const b of bounds.values()){const intrinsic=flowCell(t.cells[b.id],Number.MAX_SAFE_INTEGER,metrics).intrinsic;const target=Math.min(2000,Math.max(24,intrinsic));const sum=widths.slice(b.c0,b.c1+1).reduce((a,b)=>a+b,0);if(target>sum)for(let c=b.c0;c<=b.c1;c++)widths[c]+=(target-sum)/(b.c1-b.c0+1);}input={...t,columns:t.columns.map((c,i)=>({...c,width:widths[i]}))};}
 // An indivisible grapheme must fit even in fixed-width mode. Expand only when needed.
 const minima=t.columns.map(()=>24),seg=new Intl.Segmenter(undefined,{granularity:'grapheme'}),{bounds:cellBounds}=occupancy(t);
 for(const b of cellBounds.values()){const cell=t.cells[b.id];let required=24;for(const run of runsFor(cell.text,cell.runs)){const styled={bold:cell.style?.bold??false,...cell.style?.textStyle,...run};for(const {segment:g} of seg.segment(run.text)){if(g==='\n')continue;const w=metrics.width(g,styled);required=Math.max(required,(Number.isFinite(w)&&w>=0?w:defaultMetrics.width(g,styled))+2*paddingOf(cell));}}const sum=minima.slice(b.c0,b.c1+1).reduce((a,b)=>a+b,0);if(required>sum)for(let c=b.c0;c<=b.c1;c++)minima[c]+=(required-sum)/(b.c1-b.c0+1);}
 const flows:Record<string,CellFlow>=Object.create(null);const l=layout(input,(cell,width)=>{const f=flowCell(cell,width,metrics);flows[cell.id]=f;return f.height;},mode==='page'?options.width:undefined,minima);
 if(options.width&&l.width>options.width+.01)warnings.push('Table is wider than the requested page; preview uses a wider sheet.');
 let headerRows=0;while(t.rows[headerRows]?.role==='header')headerRows++;const {bounds}=occupancy(t);for(const b of bounds.values())if(b.r0<headerRows&&b.r1>=headerRows){headerRows=0;warnings.push('A merge crosses the header boundary; header repetition omitted.');break;}
 const headerHeight=l.heights.slice(0,headerRows).reduce((a,b)=>a+b,0);return {...l,flows,edges:resolveBorders(t,l),headerRows,headerHeight,warnings};
}
/** Keep merged groups together when possible. Oversized groups split at safe line boundaries,
 * or at the available page boundary if no common line break exists. Exact source coverage. */
export function paginateTable(l:DocumentLayout,pageHeight:number):PaginatedTable {
 if(!Number.isFinite(pageHeight)||pageHeight<24)throw RangeError('Page height must be at least 24');
 const warnings=[...l.warnings],pages:PageSlice[]=[];const ys=prefix(l.heights);const eps=1e-6;
 const blocked=new Set<number>();for(const c of l.cells){let lo=0,hi=ys.length;while(lo<hi){const m=(lo+hi)>>1;if(ys[m]<=c.y+eps)lo=m+1;else hi=m;}for(let i=lo;i<ys.length&&ys[i]<c.y+c.height-eps;i++)blocked.add(i);}
 const rowBreaks=ys.filter((_,i)=>!blocked.has(i));
 let header=l.headerHeight;if(header>=pageHeight-18||header>=l.height-eps){if(header>=pageHeight-18)warnings.push('Header too tall to repeat; original rows retained.');header=0;}
 // Union of vertical text intervals: choose cuts outside text whenever possible.
 const intervals=l.cells.flatMap(c=>l.flows[c.id].lines.filter(line=>line.parts.length).map(line=>[c.y+line.y,c.y+line.y+line.height] as [number,number])).sort((a,b)=>a[0]-b[0]);
 const union:[number,number][]=[];for(const i of intervals){const p=union.at(-1);if(p&&i[0]<p[1]-eps)p[1]=Math.max(p[1],i[1]);else union.push([...i]);}
 let start=0;while(start<l.height-eps){const repeat=pages.length&&start>=l.headerHeight-eps?header:0;const max=Math.min(l.height,start+pageHeight-repeat);let end=max,split=false;
 if(max<l.height-eps){const candidates=rowBreaks.filter(b=>b>start+eps&&b<=max+eps&&!(start===0&&b===l.headerHeight&&l.headerHeight<l.height));if(candidates.length)end=candidates.at(-1)!;else{split=true;const crossing=union.find(i=>i[0]<max-eps&&i[1]>max+eps);if(crossing&&crossing[0]>start+Math.min(18,pageHeight-repeat))end=crossing[0];else if(crossing&&!warnings.includes('Some oversized content crosses a page boundary; continuation preserves the geometry.'))warnings.push('Some oversized content crosses a page boundary; continuation preserves the geometry.');}}
 pages.push({page:pages.length+1,start,end,headerHeight:repeat,height:end-start+repeat,split});start=end;}
 return {pages,warnings};
}
