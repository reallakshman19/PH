import {deskewRaster,deskewTokens,deskewLines} from './deskew.js';
import { createTable, occupancy, type Table } from './core.js';

/** All geometry uses a common top-left, y-down coordinate space. Units are arbitrary but consistent. */
export interface SourceRect { x:number; y:number; width:number; height:number }
export interface SourceToken extends SourceRect { text:string; id?:string; confidence?:number }
export interface SourceLine { x1:number; y1:number; x2:number; y2:number }
export interface RasterInput { width:number; height:number; pixels:ArrayLike<number>; channels?:1|4; bounds?:SourceRect; threshold?:number; rotatedResample?:boolean }
export interface ReconstructionInput { region:SourceRect; tokens?:SourceToken[]; lines?:SourceLine[]; raster?:RasterInput; mode?:'auto'|'ruled'|'borderless'; tolerance?:number; headerRows?:number; deskew?:boolean; multiline?:boolean }
export interface IndexedCell { row:number; column:number; rowSpan?:number; colSpan?:number; text:string; sourceId?:string; confidence?:number }
export interface IndexedTableInput { rows:number; columns:number; cells:IndexedCell[]; headerRows?:number; columnWidths?:number[]; rowHeights?:number[] }
export interface ReconstructionResult { table:Table; method:'ruled'|'borderless'|'indexed'; warnings:string[]; xBoundaries:number[]; yBoundaries:number[]; assignments:{tokenIndex:number;cellId:string}[]; deskewAngle?:number }
type Tile = {r:number;c:number;rs:number;cs:number};
type Segment = {at:number;lo:number;hi:number};
const finite=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x);
const limit=100000;
function validRect(r:SourceRect){return r&&[r.x,r.y,r.width,r.height].every(finite)&&r.width>0&&r.height>0&&finite(r.x+r.width)&&finite(r.y+r.height);}
function validToken(t:SourceToken){return t&&typeof t.text==='string'&&[t.x,t.y,t.width,t.height].every(finite)&&t.width>=0&&t.height>=0&&finite(t.x+t.width)&&finite(t.y+t.height);}
function mid(a:number[]){const s=[...a].sort((x,y)=>x-y);return s.length?s[Math.floor(s.length/2)]:0;}
function clusters(values:number[],tol:number){const out:number[][]=[];for(const v of [...values].sort((a,b)=>a-b)){const g=out.at(-1);if(g&&v-g[0]<=tol)g.push(v);else out.push([v]);}return out.map(g=>g.reduce((a,b)=>a+b,0)/g.length);}
function clipped(v:number,lo:number,hi:number){return Math.max(lo,Math.min(hi,v));}
function locate(a:number[],v:number){let lo=0,hi=a.length-1;while(lo+1<hi){const m=(lo+hi)>>1;if(a[m]<=v)lo=m;else hi=m;}return lo;}
function recoverItem(t:Table,reason:string,payload:unknown){t.recovered.push({reason,payload:structuredClone(payload)});}
function dimensions(t:Table,x:number[],y:number[],headers=0){t.columns.forEach((c,i)=>c.width=Math.max(24,Math.min(2000,x[i+1]-x[i])));t.rows.forEach((r,i)=>{r.minHeight=Math.max(18,Math.min(2000,y[i+1]-y[i]));if(i<headers)r.role='header';});}
/** Construct physical owners once; the ordinary core owns all subsequent edits. */
function materialize(r:number,c:number,tiles:Tile[]){const t=createTable(r,c),grid=occupancy(t).grid;for(const tile of tiles){const id=grid[tile.r][tile.c]!;const a=t.cells[id];a.rowSpan=tile.rs;a.colSpan=tile.cs;for(let y=tile.r;y<tile.r+tile.rs;y++)for(let x=tile.c;x<tile.c+tile.cs;x++)if(y!==tile.r||x!==tile.c)delete t.cells[grid[y][x]!];}occupancy(t);return t;}
/** Explicit OCR cells use actual logical coordinates, never the array position. Invalid/conflicting cells are retained in recovery. */
export function fromIndexedTable(input:IndexedTableInput):ReconstructionResult {
 const warnings:string[]=[];const cells=Array.isArray(input.cells)?input.cells:[];
 const rows=Number.isSafeInteger(input.rows)&&input.rows>0?input.rows:1,columns=Number.isSafeInteger(input.columns)&&input.columns>0?input.columns:1;
 if(rows*columns>limit)throw new RangeError('Table exceeds supported dimensions; existing table is unchanged.');
 const owners=new Uint8Array(rows*columns), accepted:{tile:Tile;cell:IndexedCell;index:number}[]=[],displaced:{reason:string;cell:IndexedCell}[]=[];
 for(const [index,cell] of cells.entries()){if(!cell||!Number.isSafeInteger(cell.row)||!Number.isSafeInteger(cell.column)||cell.row<0||cell.column<0||cell.row>=rows||cell.column>=columns){displaced.push({reason:'Cell location unavailable',cell});continue;}
  const rs=Math.max(1,Math.min(rows-cell.row,Number.isSafeInteger(cell.rowSpan)?cell.rowSpan!:1)),cs=Math.max(1,Math.min(columns-cell.column,Number.isSafeInteger(cell.colSpan)?cell.colSpan!:1));
  if(rs!==(cell.rowSpan??1)||cs!==(cell.colSpan??1))warnings.push('Cell span adjusted to the table extent.');
  let collision=false;for(let y=cell.row;y<cell.row+rs;y++)for(let x=cell.column;x<cell.column+cs;x++)if(owners[y*columns+x])collision=true;
  if(collision){displaced.push({reason:'Overlapping OCR cell',cell});continue;}
  for(let y=cell.row;y<cell.row+rs;y++)for(let x=cell.column;x<cell.column+cs;x++)owners[y*columns+x]=1;
  accepted.push({tile:{r:cell.row,c:cell.column,rs,cs},cell,index});
 }
 const t=materialize(rows,columns,accepted.map(a=>a.tile)),g=occupancy(t).grid;
 const assignments:ReconstructionResult['assignments']=[];for(const {tile,cell,index} of accepted){const id=g[tile.r][tile.c]!;t.cells[id].text=typeof cell.text==='string'?cell.text:String(cell.text??'');assignments.push({tokenIndex:index,cellId:id});}
 for(const {reason,cell} of displaced)recoverItem(t,reason,cell);
 if(displaced.length)warnings.push(`${displaced.length} conflicting or unplaced cell(s) retained in recovery.`);
 const x=[0],y=[0];for(let i=0;i<columns;i++){const w=input.columnWidths?.[i];x.push(x.at(-1)!+(finite(w)&&w>0?Math.min(w,2000):120));}for(let i=0;i<rows;i++){const h=input.rowHeights?.[i];y.push(y.at(-1)!+(finite(h)&&h>0?Math.min(h,2000):28));}dimensions(t,x,y,input.headerRows??0);
 return {table:t,method:'indexed',warnings,xBoundaries:x,yBoundaries:y,assignments};
}
/** Coverage is a union of intervals: duplicate strokes cannot artificially raise coverage. */
function coverage(s:Segment[],at:number,lo:number,hi:number,tol:number){const v=s.filter(l=>Math.abs(l.at-at)<=tol&&l.hi>lo&&l.lo<hi).map(l=>[Math.max(lo,l.lo),Math.min(hi,l.hi)]).sort((a,b)=>a[0]-b[0]);let total=0,end=lo;for(const [a,b] of v){if(b<=end)continue;total+=b-Math.max(a,end);end=b;}return total/Math.max(1e-9,hi-lo);}
function segments(lines:SourceLine[],region:SourceRect,tol:number){const h:Segment[]=[],v:Segment[]=[];for(const l of lines){if(!l||![l.x1,l.x2,l.y1,l.y2].every(finite))continue;const dx=Math.abs(l.x2-l.x1),dy=Math.abs(l.y2-l.y1);if(dx>=tol*2&&dy<=Math.min(tol,dx*.12)){const at=(l.y1+l.y2)/2;if(at<region.y-tol||at>region.y+region.height+tol)continue;const lo=Math.max(region.x,Math.min(l.x1,l.x2)),hi=Math.min(region.x+region.width,Math.max(l.x1,l.x2));if(hi>lo)h.push({at,lo,hi});}else if(dy>=tol*2&&dx<=Math.min(tol,dy*.12)){const at=(l.x1+l.x2)/2;if(at<region.x-tol||at>region.x+region.width+tol)continue;const lo=Math.max(region.y,Math.min(l.y1,l.y2)),hi=Math.min(region.y+region.height,Math.max(l.y1,l.y2));if(hi>lo)v.push({at,lo,hi});}}return {h,v};}
/** Recover straight dark runs from an already deskewed grayscale/RGBA crop. No OCR or external model is bundled. */
export function detectRasterLines(r:RasterInput):SourceLine[]{
 const {width:w,height:h,pixels:p}=r,ch=r.channels??1;if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<2||h<2||w*h>16000000||!p||p.length!==w*h*ch||![1,4].includes(ch))throw Error('Invalid or oversized raster crop');
 const b=r.bounds??{x:0,y:0,width:w,height:h};if(!validRect(b))throw Error('Invalid raster bounds');const threshold=r.threshold??150;const dark=(x:number,y:number)=>{const i=(y*w+x)*ch;return ch===1?p[i]<threshold:p[i+3]>100&&(.299*p[i]+.587*p[i+1]+.114*p[i+2])<threshold;};const lines:SourceLine[]=[];
 for(const horizontal of [true,false]){const n=horizontal?h:w,m=horizontal?w:h,min=Math.max(12,Math.ceil(m*.12)),gap=r.rotatedResample?Math.max(2,Math.min(5,Math.ceil(m*.014))):Math.max(1,Math.min(3,Math.floor(m*.006)));for(let a=0;a<n;a++){let start=-1,last=-1,hits=0;const flush=()=>{if(start>=0&&last-start+1>=min&&(!r.rotatedResample||hits/(last-start+1)>=.65)){const x1=horizontal?start:a,x2=horizontal?last+1:a,y1=horizontal?a:start,y2=horizontal?a:last+1;lines.push({x1:b.x+x1*b.width/w,x2:b.x+x2*b.width/w,y1:b.y+y1*b.height/h,y2:b.y+y2*b.height/h});}start=last=-1;hits=0;};for(let z=0;z<m;z++){if(dark(horizontal?z:a,horizontal?a:z)){if(start<0)start=z;last=z;hits++;}else if(start>=0&&z-last>gap)flush();}flush();}}
 return lines;
}
function tokenText(tokens:SourceToken[],indices:number[]){const heights=indices.map(i=>tokens[i].height).filter(h=>h>0),tol=Math.max(.5,mid(heights)*.5);const rows:number[][]=[];for(const i of [...indices].sort((a,b)=>(tokens[a].y+tokens[a].height/2)-(tokens[b].y+tokens[b].height/2))){const g=rows.at(-1);if(g&&Math.abs(tokens[i].y+tokens[i].height/2-tokens[g[0]].y-tokens[g[0]].height/2)<=tol)g.push(i);else rows.push([i]);}return rows.map(r=>r.sort((a,b)=>tokens[a].x-tokens[b].x).map(i=>tokens[i].text).join(' ')).join('\n');}
function assign(t:Table,x:number[],y:number[],tokens:SourceToken[],warnings:string[],tolerance:number){const {grid,bounds}=occupancy(t),groups=new Map<string,number[]>(),assignments:ReconstructionResult['assignments']=[];let outside=0,ambiguous=0;
 for(let i=0;i<tokens.length;i++){const p=tokens[i];if(!validToken(p)){recoverItem(t,'Invalid source token geometry',p);outside++;continue;}const cx=p.x+p.width/2,cy=p.y+p.height/2;if(cx<x[0]-tolerance||cx>x.at(-1)!+tolerance||cy<y[0]-tolerance||cy>y.at(-1)!+tolerance){recoverItem(t,'Token outside reconstructed grid',p);outside++;continue;}
  const c0=locate(x,p.x),c1=locate(x,p.x+p.width),r0=locate(y,p.y),r1=locate(y,p.y+p.height);const candidates=new Set<string>();for(let r=r0;r<=r1;r++)for(let c=c0;c<=c1;c++)candidates.add(grid[r][c]!);let best=grid[locate(y,cy)][locate(x,cx)]!,score=-1,second=-1;
  for(const id of candidates){const b=bounds.get(id)!;const overlap=Math.max(0,Math.min(p.x+p.width,x[b.c1+1])-Math.max(p.x,x[b.c0]))*Math.max(0,Math.min(p.y+p.height,y[b.r1+1])-Math.max(p.y,y[b.r0]));if(overlap>score){second=score;score=overlap;best=id;}else second=Math.max(second,overlap);}
  if(p.width*p.height===0)best=grid[locate(y,cy)][locate(x,cx)]!;
  if(score>0&&second>=score*.65){ambiguous++;recoverItem(t,'Token crosses cell boundaries; assigned by overlap',p);}const a=groups.get(best)??[];a.push(i);groups.set(best,a);assignments.push({tokenIndex:i,cellId:best});
 }
 for(const [id,indices] of groups)t.cells[id].text=tokenText(tokens,indices);
 if(outside)warnings.push(`${outside} source token(s) retained outside the reconstructed grid.`);if(ambiguous)warnings.push(`${ambiguous} token(s) cross cell boundaries; editable best-effort placement used.`);return assignments;
}
/** Union only rectangular components whose entire internal boundary is absent. Partial rules do not prove merges. */
function ruledTiles(x:number[],y:number[],h:Segment[],v:Segment[],tol:number,warnings:string[]){const nr=y.length-1,nc=x.length-1,n=nr*nc;if(n>limit)throw Error('Reconstructed grid exceeds supported table size');const parent=Int32Array.from({length:n},(_,i)=>i);const find=(i:number):number=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}return i;};const union=(a:number,b:number)=>{a=find(a);b=find(b);if(a!==b)parent[b]=a;};const vedge=new Float32Array(n),hedge=new Float32Array(n);
 for(let r=0;r<nr;r++)for(let c=0;c<nc;c++){const i=r*nc+c;if(c+1<nc){vedge[i]=coverage(v,x[c+1],y[r],y[r+1],tol);if(vedge[i]<.12)union(i,i+1);}if(r+1<nr){hedge[i]=coverage(h,y[r+1],x[c],x[c+1],tol);if(hedge[i]<.12)union(i,i+nc);}}
 const components=new Map<number,number[]>();for(let i=0;i<n;i++){const k=find(i),a=components.get(k)??[];a.push(i);components.set(k,a);}const tiles:Tile[]=[];let uncertain=0;
 for(const a of components.values()){let r0=nr,r1=0,c0=nc,c1=0;for(const i of a){const r=Math.floor(i/nc),c=i%nc;r0=Math.min(r0,r);r1=Math.max(r1,r);c0=Math.min(c0,c);c1=Math.max(c1,c);}let rectangular=a.length===(r1-r0+1)*(c1-c0+1);if(rectangular)for(const i of a){const r=Math.floor(i/nc),c=i%nc;if((c<c1&&vedge[i]>=.12)||(r<r1&&hedge[i]>=.12))rectangular=false;}
 // Missing outer edges alone are not merge evidence. Require perimeter support for compound cells.
 if(rectangular&&a.length>1){const perimeter=[coverage(h,y[r0],x[c0],x[c1+1],tol),coverage(h,y[r1+1],x[c0],x[c1+1],tol),coverage(v,x[c0],y[r0],y[r1+1],tol),coverage(v,x[c1+1],y[r0],y[r1+1],tol)];if(perimeter.filter(k=>k>=.65).length<3)rectangular=false;}
 if(rectangular)tiles.push({r:r0,c:c0,rs:r1-r0+1,cs:c1-c0+1});else{uncertain++;for(const i of a)tiles.push({r:Math.floor(i/nc),c:i%nc,rs:1,cs:1});}}
 if(uncertain)warnings.push(`${uncertain} ambiguous merge group(s) kept as separate editable cells.`);return tiles;
}
function borderlessAxes(region:SourceRect,tokens:SourceToken[],tol:number,multiline=false){const ts=tokens.filter(t=>validToken(t)&&t.x+t.width/2>=region.x&&t.x+t.width/2<=region.x+region.width&&t.y+t.height/2>=region.y&&t.y+t.height/2<=region.y+region.height);if(!ts.length)return {x:[region.x,region.x+region.width],y:[region.y,region.y+region.height]};const height=Math.max(1,mid(ts.map(t=>t.height).filter(v=>v>0))),rowTol=Math.max(tol,height*.65);const centers=clusters(ts.map(t=>t.y+t.height/2),rowTol);const rows=centers.map(()=>[] as SourceToken[]);for(const t of ts){let best=0;for(let i=1;i<centers.length;i++)if(Math.abs(centers[i]-t.y-t.height/2)<Math.abs(centers[best]-t.y-t.height/2))best=i;rows[best].push(t);}
 const groups=rows.map(row=>{const out:SourceRect[]=[];for(const t of row.sort((a,b)=>a.x-b.x)){const prev=out.at(-1);if(prev&&t.x-(prev.x+prev.width)<=Math.max(tol,height*.75)){prev.width=Math.max(prev.x+prev.width,t.x+t.width)-prev.x;}else out.push({...t});}return out;});
 const anchors=clusters(groups.flatMap(r=>r.map(t=>t.x)),Math.max(tol,height*.7));const repeated=anchors.filter(a=>groups.filter(g=>g.some(t=>Math.abs(t.x-a)<=Math.max(tol,height*.7))).length>=Math.min(2,groups.length));const chosen=repeated.length>=2?repeated:groups.reduce((a,b)=>b.length>a.length?b:a,[] as SourceRect[]).map(t=>t.x);const starts=[...chosen].sort((a,b)=>a-b);const x=[region.x,...starts.slice(1).map(a=>clipped(a-Math.max(tol,height*.3),region.x,region.x+region.width)),region.x+region.width];const cuts:number[]=[];for(let i=1;i<centers.length;i++){const g=groups[i],prev=groups[i-1],following=groups[i+1];const single=g.length===1&&starts.length>=2&&g[0].x>starts[0]+height&&starts.slice(1).some(a=>Math.abs(a-g[0].x)<=Math.max(tol,height*.7));const close=centers[i]-centers[i-1]<=height*1.65;const anchor=prev.some(p=>Math.abs(p.x-starts[0])<=Math.max(tol,height*.7));const nextAnchor=following?.some(p=>Math.abs(p.x-starts[0])<=Math.max(tol,height*.7));if(multiline&&single&&close&&anchor&&prev.length>=2&&nextAnchor&&centers[i+1]-centers[i]>centers[i]-centers[i-1])continue;cuts.push((centers[i]+centers[i-1])/2);}const y=[region.y,...cuts,region.y+region.height];return {x:[...new Set(x)].sort((a,b)=>a-b),y:[...new Set(y)].sort((a,b)=>a-b)};}
export function reconstructTable(input:ReconstructionInput):ReconstructionResult {
 if(input.deskew&&input.raster){try{const d=deskewRaster({...input.raster,bounds:input.raster.bounds??input.region});if(d.angleDegrees){const result=reconstructTable({...input,deskew:false,region:d.transformRect(input.region),raster:{...d.raster,rotatedResample:true},tokens:deskewTokens(d,input.tokens??[]),lines:deskewLines(d,input.lines??[])});return {...result,deskewAngle:d.angleDegrees};}}catch(e){const result=reconstructTable({...input,deskew:false});result.warnings.unshift('Deskew unavailable; original geometry used: '+String(e));return result;}}
 if(!validRect(input.region))throw Error('Invalid source region');const r=input.region,tokens=Array.isArray(input.tokens)?input.tokens:[],warnings:string[]=[];const rasterScale=input.raster&&input.raster.width>0&&input.raster.height>0?Math.max((input.raster.bounds??r).width/input.raster.width,(input.raster.bounds??r).height/input.raster.height):0;const textTol=finite(input.tolerance)&&input.tolerance>0?input.tolerance:Math.max(.25,Math.min(2,Math.min(r.width,r.height)*.003));let tol=textTol;let lines=Array.isArray(input.lines)?input.lines:[];
 if(input.raster)try{lines=[...lines,...detectRasterLines({...input.raster,bounds:input.raster.bounds??r})];if(!finite(input.tolerance)||input.tolerance<=0)tol=Math.max(textTol,finite(rasterScale)?Math.min(rasterScale*(input.raster.rotatedResample?3:1.6),Math.min(r.width,r.height)*.03):0);}catch(e){warnings.push('Raster geometry unavailable: '+String(e));}
 const {h,v}=segments(lines,r,tol),sx=clusters(v.map(s=>s.at),tol),sy=clusters(h.map(s=>s.at),tol);let x:number[],y:number[],method:ReconstructionResult['method'],tiles:Tile[]=[];
 // At least two horizontal and vertical coordinates are required; otherwise fall back to text geometry.
 if(input.mode!=='borderless'&&sx.length>=2&&sy.length>=2){x=sx;y=sy;method='ruled';if((x.length-1)*(y.length-1)>limit){warnings.push('Excessive detected rule coordinates; using text alignment.');({x,y}=borderlessAxes(r,tokens,textTol,input.multiline));method='borderless';}else tiles=ruledTiles(x,y,h,v,tol,warnings);}
 else{({x,y}=borderlessAxes(r,tokens,textTol,input.multiline));method='borderless';if(input.mode==='ruled')warnings.push('Insufficient ruled geometry; using text alignment.');}
 if((x.length-1)*(y.length-1)>limit){warnings.push('Grid too large; source text retained in one editable cell.');x=[r.x,r.x+r.width];y=[r.y,r.y+r.height];tiles=[];method='borderless';}
 const table=materialize(y.length-1,x.length-1,tiles);dimensions(table,x,y,input.headerRows??0);const assignments=assign(table,x,y,tokens,warnings,tol);return {table,method,warnings,xBoundaries:x,yBoundaries:y,assignments};
}
/** Adapter for source exports from PDF/OCR hosts. The geometry extraction itself belongs to the host. */
export function importReconstruction(payload:unknown):ReconstructionResult {if(!payload||typeof payload!=='object')throw Error('Expected a reconstruction input object');const p=payload as Record<string,unknown>;if(p.kind==='indexed-table')return fromIndexedTable(p as unknown as IndexedTableInput);if(p.kind==='table-geometry')return reconstructTable(p as unknown as ReconstructionInput);throw Error('Expected kind: table-geometry or indexed-table');}
