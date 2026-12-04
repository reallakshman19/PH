import {occupancy,type Table} from './core.js';
import {compactRuns,runsFor,cleanStyle,type TextRun,type RunStyle} from './content.js';
import {fromIndexedTable,type IndexedCell} from './reconstruction.js';
const escapeHtml=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const hex=(s:string)=>/^#[0-9a-f]{6}$/i.test(s)?s:undefined;
function htmlColor(s:string){const v=s.trim();if(hex(v))return v;if(/^#[0-9a-f]{3}$/i.test(v))return '#'+[...v.slice(1)].map(c=>c+c).join('');const m=/^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(v);return m&&m.slice(1).every(n=>+n<=255)?'#'+m.slice(1).map(n=>(+n).toString(16).padStart(2,'0')).join(''):undefined;}
function htmlLength(s:string){const m=/^(\d+(?:\.\d+)?)(px|pt)?$/.exec(s.trim());return m?+m[1]*(m[2]==='pt'?4/3:1):undefined;}
/** Parse in an inert template. Never attach imported markup or load its resources. */
export function importHtmlTable(source:string, dom:Document=document):Table {
 const tpl=dom.createElement('template');tpl.innerHTML=source;const table=tpl.content.querySelector('table');if(!table)throw Error('No HTML table found');
 const rows=Array.from(table.rows),used=new Set<string>(),cells:IndexedCell[]=[],details:{runs:TextRun[];style:Table['cells'][string]['style']}[]=[];let columns=0,headerRows=0;
 const key=(r:number,c:number)=>`${r}:${c}`;
 for(const [r,row] of rows.entries()){
  let c=0;const isHeader=row.parentElement?.tagName==='THEAD'||(row.cells.length>0&&Array.from(row.cells).every(e=>e.tagName==='TH'));if(isHeader&&headerRows===r)headerRows++;
  for(const node of Array.from(row.cells)){
   const rs=Math.max(1,Math.min(node.rowSpan===0?rows.length-r:node.rowSpan,rows.length-r)),cs=Math.max(1,node.colSpan);
   while(Array.from({length:cs},(_,i)=>used.has(key(r,c+i))).some(Boolean))c++;
   if((c+cs)*Math.max(1,rows.length)>100000)throw Error('HTML table exceeds supported dimensions');
   for(let y=r;y<r+rs;y++)for(let x=c;x<c+cs;x++)used.add(key(y,x));
   const runs:TextRun[]=[];const push=(text:string,style:RunStyle)=>{if(text)runs.push({text,...style});};
   function walk(n:Node,parent:RunStyle){if(n.nodeType===3){push(n.nodeValue??'',parent);return;}if(n.nodeType!==1)return;const e=n as HTMLElement,tag=e.tagName;if(['SCRIPT','STYLE','IFRAME','OBJECT','EMBED','TEMPLATE','NOSCRIPT'].includes(tag))return;if(tag==='BR'){push('\n',parent);return;}if(tag==='IMG'){push(e.getAttribute('alt')??'',parent);return;}const style={...parent};if(['B','STRONG'].includes(tag)||e.style.fontWeight==='bold'||+e.style.fontWeight>=600)style.bold=true;if(e.style.fontWeight==='normal')style.bold=false;if(['I','EM'].includes(tag)||e.style.fontStyle==='italic')style.italic=true;if(e.style.fontStyle==='normal')style.italic=false;if(tag==='U'||e.style.textDecoration.includes('underline'))style.underline=true;if(tag==='SUP'||e.style.verticalAlign==='super')style.script='super';if(tag==='SUB'||e.style.verticalAlign==='sub')style.script='sub';const size=htmlLength(e.style.fontSize),color=htmlColor(e.style.color);if(size!==undefined)style.size=size;if(color)style.color=color;const block=['P','DIV','LI','TR'].includes(tag);if(block&&runs.length&&!runs.at(-1)!.text.endsWith('\n'))push('\n',style);for(const child of Array.from(e.childNodes))walk(child,style);if(block)push('\n',style);}
   walk(node,{});const normalized=compactRuns(runs);const text=normalized.map(v=>v.text).join('');const align=node.style.textAlign||node.getAttribute('align')||'';const style:NonNullable<Table['cells'][string]['style']>={};if(['left','center','right'].includes(align))style.align=align as 'left'|'center'|'right';const background=htmlColor(node.style.backgroundColor||node.getAttribute('bgcolor')||'');if(background)style.background=background;if(node.tagName==='TH'||node.style.fontWeight==='bold')style.bold=true;const borderWidth=htmlLength(node.style.borderWidth),borderColor=htmlColor(node.style.borderColor);if(borderWidth!==undefined)style.border={width:Math.min(12,borderWidth),color:borderColor??'#aeb7c0'};
   cells.push({row:r,column:c,rowSpan:rs,colSpan:cs,text});details.push({runs:normalized,style});c+=cs;columns=Math.max(columns,c);
  }
 }
 const colWidths=Array.from(table.querySelectorAll('colgroup > col')).map(e=>htmlLength((e as HTMLElement).style.width||e.getAttribute('width')||'')??120);
 const result=fromIndexedTable({rows:Math.max(1,rows.length),columns:Math.max(1,columns),cells,headerRows,columnWidths:colWidths});
 for(const {tokenIndex,cellId} of result.assignments){const d=details[tokenIndex];result.table.cells[cellId].runs=d.runs;result.table.cells[cellId].style=d.style;}
 return result.table;
}
export function exportHtmlTable(t:Table):string {
 const {grid,bounds}=occupancy(t);const rows=t.rows.map((r,y)=>`<tr>${t.columns.map((_,x)=>{const id=grid[y][x]!,b=bounds.get(id)!;if(b.r0!==y||b.c0!==x)return '';const c=t.cells[id],s=c.style??{},tag=r.role==='header'?'th':'td';const style=['white-space:pre-wrap',`text-align:${s.align??'left'}`,`font-weight:${s.bold?'bold':'normal'}`,`border:${s.border?.width??1}px solid ${hex(s.border?.color??'')??'#aeb7c0'}`,hex(s.background??'')?`background-color:${s.background}`:''].filter(Boolean).join(';');const content=runsFor(c.text,c.runs).map(run=>{const k=cleanStyle(run);const css=[k.bold!==undefined?`font-weight:${k.bold?'bold':'normal'}`:'',k.italic!==undefined?`font-style:${k.italic?'italic':'normal'}`:'',k.underline?'text-decoration:underline':'',k.script&&k.script!=='normal'?`vertical-align:${k.script}`:'',k.size?`font-size:${k.size}px`:'',k.color?`color:${k.color}`:''].filter(Boolean).join(';');return `<span${css?` style="${css}"`:''}>${escapeHtml(run.text).replace(/\n/g,'<br>')}</span>`;}).join('');return `<${tag} rowspan="${c.rowSpan}" colspan="${c.colSpan}" style="${style}">${content}</${tag}>`;}).join('')}</tr>`);const first=t.rows.findIndex(r=>r.role!=='header'),n=first<0?t.rows.length:first;return `<!doctype html><html><head><meta charset="utf-8"><title>Table Pro</title></head><body><table style="border-collapse:collapse"><colgroup>${t.columns.map(c=>`<col style="width:${c.width??120}px">`).join('')}</colgroup>${n?`<thead>${rows.slice(0,n).join('')}</thead>`:''}<tbody>${rows.slice(n).join('')}</tbody></table></body></html>`;
}
