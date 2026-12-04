import {importXlsx,exportXlsx,importDocx,exportDocx} from './office-format.js';
import {fromWriterV2} from './writer-adapter.js';
import {BrowserRecoveryStore,type RecoverySnapshot} from './storage.js';
import {importHtmlTable,exportHtmlTable} from './html-format.js';
import {importReconstruction} from './reconstruction.js';
import {runsFor,type RunStyle,type TextRun} from './content.js';
import {documentLayout,paginateTable,type DocumentLayout,type FontMetrics} from './document-layout.js';
import { type Cell, createTable, occupancy, expandSelection, deserialize, serialize, type Table, type Rect, type Command } from './core.js';
import { TableSession } from './history.js';
import { fromDelimited, parseDelimited, toDelimited } from './formats.js';
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const status = el('status'), grid = el('grid'), editor = el<HTMLTextAreaElement>('editor');
const KEY = 'table-pro.recovery.v1';
let session: TableSession;
let startup = '';
let savedAt=0,changesDuringStartup=0;
const recoveryStore=new BrowserRecoveryStore();
try {
    const raw = localStorage.getItem(KEY);
    let json=raw;if(raw){const data=JSON.parse(raw);if(typeof data.json==='string'&&typeof data.savedAt==='number'){json=data.json;savedAt=data.savedAt;}}
    session = new TableSession(json ? deserialize(json).table : createTable());
}
catch {
    session = new TableSession(createTable());
    startup = 'Local recovery unavailable. You can open a saved project.';
}
let range: Rect = { r0: 0, c0: 0, r1: 0, c1: 0 };
let focus = { r: 0, c: 0 };
let lastMessage = '';
const doc = () => session.document;
function info(s: string) { lastMessage = s; status.textContent = s; }
function persist() {changesDuringStartup++;const snapshot:RecoverySnapshot={savedAt:Math.max(Date.now(),savedAt+1),json:serialize(doc())};savedAt=snapshot.savedAt;let localOK=false;try{localStorage.setItem(KEY,JSON.stringify(snapshot));localOK=true;}catch{/* IndexedDB remains the fallback. */}void recoveryStore.write(snapshot).then(()=>{if(!localOK&&savedAt===snapshot.savedAt)info('Browser recovery saved.');}).catch(()=>{if(!localOK&&savedAt===snapshot.savedAt)info('Local recovery unavailable; use Save JSON.');});return localOK?'':' Local browser backup pending; Save JSON is available.';}
function clamp() { const t = doc(); focus = { r: Math.min(Math.max(0, focus.r), t.rows.length - 1), c: Math.min(Math.max(0, focus.c), t.columns.length - 1) }; range = { r0: Math.min(Math.max(0, range.r0), t.rows.length - 1), r1: Math.min(Math.max(0, range.r1), t.rows.length - 1), c0: Math.min(Math.max(0, range.c0), t.columns.length - 1), c1: Math.min(Math.max(0, range.c1), t.columns.length - 1) }; }
let cachedTable:Table|undefined,cachedGrid:ReturnType<typeof occupancy>;function browserOccupancy(t:Table){if(cachedTable!==t){cachedGrid=occupancy(t);cachedTable=t;}return cachedGrid;}
function cellId() { return browserOccupancy(doc()).grid[focus.r][focus.c]!; }
const ROW_WINDOW=80, ROW_WINDOW_THRESHOLD=200;let currentWindow={start:0,end:0};
function rowWindow(t:Table,bounds:Map<string,import('./core.js').Bounds>){if(t.rows.length<=ROW_WINDOW_THRESHOLD)return {start:0,end:t.rows.length};let start=Math.floor(focus.r/ROW_WINDOW)*ROW_WINDOW,end=Math.min(t.rows.length,start+ROW_WINDOW);let changed=true;while(changed){changed=false;for(const b of bounds.values()){if(b.r0<end&&b.r1>=start&&(b.r0<start||b.r1>=end)){start=Math.min(start,b.r0);end=Math.max(end,b.r1+1);changed=true;}}}return {start,end};}
function colName(i: number) { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26))
    s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; }
function select(r: number, c: number, extend = false) { focus = { r, c }; range = extend ? { ...range, r1: r, c1: c } : { r0: r, c0: c, r1: r, c1: c }; render(); }
function applyRunStyle(node:HTMLElement,r:TextRun){if(r.bold!==undefined)node.style.fontWeight=r.bold?'bold':'normal';if(r.italic)node.style.fontStyle='italic';node.style.textDecoration=[r.underline?'underline':'',r.strikethrough?'line-through':''].filter(Boolean).join(' ');if(r.fontFamily)node.style.fontFamily=r.fontFamily;if(r.color)node.style.color=r.color;if(r.size)node.style.fontSize=r.size+'px';if(r.script==='super'||r.script==='sub'){node.style.verticalAlign=r.script;node.style.fontSize=(r.size??14)*.72+'px';}}
function renderCellText(node:HTMLElement,cell:Cell){node.replaceChildren();for(const r of runsFor(cell.text,cell.runs)){const span=document.createElement('span');span.textContent=r.text;applyRunStyle(span,{...cell.style?.textStyle,...r});node.append(span);}}
function render() { clamp(); const t = doc(), { grid: g, bounds } = browserOccupancy(t), selection = expandSelection(t, range); currentWindow=rowWindow(t,bounds);el('rowWindow').hidden=t.rows.length<=ROW_WINDOW_THRESHOLD;el('windowInfo').textContent=`Rows ${currentWindow.start+1}–${currentWindow.end} / ${t.rows.length}`; const active = cellId(); const table = document.createElement('table'); table.setAttribute('aria-label', 'Editable table'); const cg = document.createElement('colgroup'); const headerCol = document.createElement('col'); headerCol.style.width = '45px'; cg.append(headerCol); for (const c of t.columns) {
    const col = document.createElement('col');
    col.style.width = (c.width ?? 120) + 'px';
    cg.append(col);
} table.append(cg); const head = table.createTHead().insertRow(); head.append(document.createElement('th')); t.columns.forEach((_, i) => { const th = document.createElement('th'); th.textContent = colName(i); head.append(th); }); const body = table.createTBody(); t.rows.slice(currentWindow.start,currentWindow.end).forEach((r, i) => { const y=i+currentWindow.start;const tr = body.insertRow(); tr.style.height = (r.minHeight ?? 28) + 'px'; const th = document.createElement('th'); th.textContent = String(y + 1); tr.append(th); t.columns.forEach((_, x) => { const id = g[y][x]!, b = bounds.get(id)!; if (b.r0 !== y || b.c0 !== x)
    return; const c = t.cells[id], td = tr.insertCell(); td.rowSpan = c.rowSpan; td.colSpan = c.colSpan; renderCellText(td,c); td.dataset.cellId = id; td.dataset.row = String(y); td.dataset.col = String(x); td.tabIndex = -1; td.style.fontWeight = c.style?.bold ? 'bold' : 'normal'; td.style.textAlign = c.style?.align ?? 'left'; if (c.style?.background)
    td.style.backgroundColor = c.style.background; if(c.style?.border){td.style.borderWidth=c.style.border.width+'px';td.style.borderColor=c.style.border.color;} if (b.r0 <= selection.r1 && b.r1 >= selection.r0 && b.c0 <= selection.c1 && b.c1 >= selection.c0)
    td.classList.add('selected'); td.addEventListener('click', e => { commitEdit(); select(y, x, e.shiftKey); grid.focus(); }); td.addEventListener('dblclick', () => editor.focus()); }); }); grid.replaceChildren(table); editor.value = t.cells[active].text; el('address').textContent = colName(focus.c) + (focus.r + 1); el<HTMLInputElement>('width').value = String(t.columns[focus.c].width ?? 120); el<HTMLSelectElement>('align').value = t.cells[active].style?.align ?? 'left'; el<HTMLButtonElement>('undo').disabled = !session.canUndo; el<HTMLButtonElement>('redo').disabled = !session.canRedo; el<HTMLInputElement>('headers').value=String(t.rows.findIndex(r=>r.role!=='header')===-1?t.rows.length:t.rows.findIndex(r=>r.role!=='header')); el('recovery').hidden = !t.recovered.length; el('recoveryText').textContent = JSON.stringify(t.recovered, null, 2); if(grid.hidden)renderPreview(); status.textContent = `${t.rows.length} rows × ${t.columns.length} columns · Revision ${t.revision}${lastMessage ? ' · ' + lastMessage : ''}`; }
function run(cmd: Command) { try {
    session.execute(cmd);
    lastMessage = persist();
    render();
    return true;
}
catch (e) {
    info(e instanceof Error ? e.message : String(e));
    return false;
} }
function commitEdit() { const id = cellId(); if (doc().cells[id].text !== editor.value)
    return run({ type: 'edit', id, text: editor.value }); return true; }
function action(id: string, cb: () => void) { el(id).addEventListener('click', () => { if (commitEdit())
    cb(); }); }
function replace(t: Table, message: string) { session = new TableSession(t); focus = { r: 0, c: 0 }; range = { r0: 0, c0: 0, r1: 0, c1: 0 }; lastMessage = message + persist(); render(); }
function download(name: string, text: string | Uint8Array, mime: string) { const blob = new Blob([typeof text === 'string' ? text : new Uint8Array(text).buffer], { type: mime }), url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
action('new', () => { if (!confirm('Start a new table? Save the existing table first if needed.'))
    return; replace(createTable(), 'New table'); });
action('open', () => el<HTMLInputElement>('file').click());
el<HTMLInputElement>('file').onchange = async (e) => { const input = e.currentTarget as HTMLInputElement, f = input.files?.[0]; if (!f)
    return; const before=session,revision=doc().revision; try {
    let opened:Table;let message='Project opened';
    if (/\.(xlsx|docx)$/i.test(f.name)) {const bytes=new Uint8Array(await f.arrayBuffer()), index=Math.max(0,Number(el<HTMLInputElement>('officeIndex').value)-1||0);const result=await (/\.xlsx$/i.test(f.name)?importXlsx(bytes,index):importDocx(bytes,index));opened=result.table;message=`${result.name} (${index+1}/${result.count}) imported. ${result.warnings.join(' ')}`;}
    else {const s=await f.text();
    if (/\.csv$/i.test(f.name))
        {opened=fromDelimited(s);message='CSV imported';}
    else if (/\.html?$/i.test(f.name))
        {opened=importHtmlTable(s);message='HTML table imported';}
    else if (/\.tsv$/i.test(f.name))
        {opened=fromDelimited(s,'\t');message='TSV imported';}
    else {
        const raw=JSON.parse(s);
        const r=raw.schemaVersion===1?deserialize(s):fromWriterV2(raw);
        opened=r.table;message=('messages' in r?r.messages:r.warnings).join('; ')||message;
    }
    }
    if(session!==before||doc().revision!==revision||editor.value!==doc().cells[cellId()].text){download('imported.tablepro',serialize(opened),'application/json');info('Current table changed; imported table downloaded separately.');return;}replace(opened,message);
}
catch (err) {
    info('Open failed: ' + String(err));
}
finally {
    input.value = '';
} };
action('reconstruct', () => el<HTMLInputElement>('reconstructionFile').click());
el<HTMLInputElement>('reconstructionFile').onchange=async e=>{const input=e.currentTarget as HTMLInputElement,f=input.files?.[0];if(!f)return;const before=session,revision=doc().revision;try{const result=importReconstruction(JSON.parse(await f.text()));if(session!==before||doc().revision!==revision||editor.value!==doc().cells[cellId()].text){download('reconstructed.tablepro',serialize(result.table),'application/json');info('Current table changed; reconstructed table downloaded separately.');return;}replace(result.table,`${result.method} reconstruction · ${result.warnings.join(' ')||'Editable table imported'}`);}catch(err){info('Reconstruction import failed; existing table unchanged: '+String(err));}finally{input.value='';}};
action('save', () => download('table.tablepro', serialize(doc()), 'application/json'));
action('xlsxExport',()=>download('table.xlsx',exportXlsx(doc()),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
action('docxExport',()=>download('table.docx',exportDocx(doc()),'application/vnd.openxmlformats-officedocument.wordprocessingml.document'));
action('htmlExport',()=>download('table.html',exportHtmlTable(doc()),'text/html;charset=utf-8'));
action('csv', () => download('table.csv', toDelimited(doc()), 'text/csv;charset=utf-8'));
action('undo', () => { session.undo(); lastMessage = persist(); render(); });
action('redo', () => { session.redo(); lastMessage = persist(); render(); });
action('prevWindow',()=>select(Math.max(0,currentWindow.start-1),focus.c));
action('nextWindow',()=>select(Math.min(doc().rows.length-1,currentWindow.end),focus.c));
el<HTMLInputElement>('jumpRow').addEventListener('change',e=>{if(commitEdit())select(Math.max(0,Math.min(doc().rows.length-1,Math.trunc(Number((e.currentTarget as HTMLInputElement).value)||1)-1)),focus.c);});
action('addrow', () => run({ type: 'insertRow', index: focus.r + 1 }));
action('addcol', () => run({ type: 'insertColumn', index: focus.c + 1 }));
action('delrow', () => run({ type: 'deleteRow', index: focus.r }));
action('delcol', () => run({ type: 'deleteColumn', index: focus.c }));
action('merge', () => run({ type: 'merge', range }));
action('split', () => run({ type: 'split', id: cellId() }));
action('bold', () => run({ type: 'style', range, style: { bold: !doc().cells[cellId()].style?.bold } }));
action('apply', () => { });
el<HTMLSelectElement>('align').onchange = e => { const align = (e.currentTarget as HTMLSelectElement).value as 'left' | 'center' | 'right'; if (commitEdit())
    run({ type: 'style', range, style: { align } }); };
el<HTMLInputElement>('width').onchange = e => { const width = Number((e.currentTarget as HTMLInputElement).value); if (commitEdit())
    run({ type: 'resizeColumn', index: focus.c, width }); };
action('copy', () => { const g = occupancy(doc()).grid, b = expandSelection(doc(), range), seen = new Set<string>(), lines: string[][] = []; for (let y = b.r0; y <= b.r1; y++) {
    const row: string[] = [];
    for (let x = b.c0; x <= b.c1; x++) {
        const id = g[y][x]!;
        const v = seen.has(id) ? '' : doc().cells[id].text;
        seen.add(id);
        row.push('"' + v.replaceAll('"', '""') + '"');
    }
    lines.push(row);
} navigator.clipboard.writeText(lines.map(r => r.join('\t')).join('\n')).then(() => info('Selection copied')).catch(() => info('Clipboard unavailable; use Export CSV.')); });
action('copyRecovery', () => { navigator.clipboard.writeText(JSON.stringify(doc().recovered, null, 2)).catch(() => info('Select and copy recovered text manually.')); });
editor.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    commitEdit();
    grid.focus();
}
else if (e.key === 'Tab') {
    e.preventDefault();
    commitEdit();
    move(0, e.shiftKey ? -1 : 1, true);
    editor.focus();
}
else if (e.key === 'Escape') {
    editor.value = doc().cells[cellId()].text;
    grid.focus();
} });
editor.addEventListener('blur', () => { const id = cellId(), text = editor.value; if (doc().cells[id].text === text)
    return; try {
    session.execute({ type: 'edit', id, text });
    lastMessage = persist();
    for (const td of grid.querySelectorAll<HTMLElement>('[data-cell-id]'))
        if (td.dataset.cellId === id)
            renderCellText(td,doc().cells[id]);
    el<HTMLButtonElement>('undo').disabled = !session.canUndo;
    el<HTMLButtonElement>('redo').disabled = !session.canRedo;
    if(grid.hidden)renderPreview(); info(`Revision ${doc().revision}${lastMessage}`);
}
catch (e) {
    info(String(e));
} });
function move(dr: number, dc: number, tab = false, extend = false) { const t = doc(), b = occupancy(t).bounds.get(cellId())!; let r = dr > 0 ? b.r1 + dr : dr < 0 ? b.r0 + dr : focus.r, c = dc > 0 ? b.c1 + dc : dc < 0 ? b.c0 + dc : focus.c; if (tab && c >= t.columns.length) {
    r++;
    c = 0;
} if (tab && c < 0) {
    r--;
    c = t.columns.length - 1;
} select(Math.min(t.rows.length - 1, Math.max(0, r)), Math.min(t.columns.length - 1, Math.max(0, c)), extend); }
grid.addEventListener('keydown', e => { const keys: Record<string, [
    number,
    number
]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }; if (keys[e.key]) {
    e.preventDefault();
    move(...keys[e.key], false, e.shiftKey);
}
else if (e.key === 'Tab') {
    e.preventDefault();
    move(0, e.shiftKey ? -1 : 1, true);
}
else if (e.key === 'Enter' || e.key === 'F2') {
    e.preventDefault();
    editor.focus();
}
else if (e.key === 'Delete') {
    e.preventDefault();
    run({ type: 'edit', id: cellId(), text: '' });
}
else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) session.redo(); else session.undo();
    lastMessage = persist();
    render();
} });
grid.addEventListener('paste', e => { const text = e.clipboardData?.getData('text/plain'); if (text === undefined)
    return; e.preventDefault(); try {
    run({ type: 'paste', r: focus.r, c: focus.c, values: parseDelimited(text, '\t') });
}
catch (err) {
    info(String(err));
} });

function formatSelection(style:RunStyle){const a=editor.selectionStart,b=editor.selectionEnd,id=cellId();if(!commitEdit())return;const len=doc().cells[id].text.length;run({type:'formatText',id,start:a===b?0:a,end:a===b?len:b,style});editor.focus();editor.setSelectionRange(a,b);}
for(const [key,style] of Object.entries({richBold:{bold:true},richItalic:{italic:true},richUnderline:{underline:true},richSuper:{script:'super'},richSub:{script:'sub'},richClear:{bold:false,italic:false,underline:false,script:'normal',size:14,color:'#20252b'}}) as [string,RunStyle][]){el(key).addEventListener('mousedown',e=>e.preventDefault());el(key).addEventListener('click',()=>formatSelection(style));}
el<HTMLInputElement>('fontSize').addEventListener('change',e=>formatSelection({size:Number((e.currentTarget as HTMLInputElement).value)}));
el<HTMLInputElement>('headers').addEventListener('change',e=>{const count=Number((e.currentTarget as HTMLInputElement).value);if(commitEdit())run({type:'setHeaderRows',count});});
for(const [key,width] of [['borderOff',0],['borderOn',1]] as const)action(key,()=>run({type:'style',range,style:{border:{width,color:'#aeb7c0'}}}));
const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
const browserMetrics:FontMetrics={width:(text,r)=>{if(!ctx)return text.length*(r.size??14)*.56;ctx.font=`${r.italic?'italic':'normal'} ${r.bold?'bold':'normal'} ${(r.size??14)*(r.script&&r.script!=='normal'?.72:1)}px ${r.fontFamily||'system-ui'}`;return ctx.measureText(text).width;}};
function makeFragment(l:DocumentLayout,start:number,end:number){const frag=document.createElement('div');frag.className='page-fragment';frag.style.width=l.width+'px';frag.style.height=(end-start)+'px';
 for(const c of l.cells){if(c.y+c.height<=start||c.y>=end)continue;const cell=doc().cells[c.id];const box=document.createElement('div');box.className='resolved-cell';Object.assign(box.style,{left:c.x+'px',top:(c.y-start)+'px',width:c.width+'px',height:c.height+'px',backgroundColor:cell.style?.background??'white'});
 for(const line of l.flows[c.id].lines){if(c.y+line.y+line.height<=start||c.y+line.y>=end)continue;const align=cell.style?.align??'left';const pad=cell.style?.padding??7;const left=pad+Math.max(0,c.width-2*pad-line.width)*(align==='right'?1:align==='center'?.5:0);for(const p of line.parts){const span=document.createElement('span');span.textContent=p.run.text;span.className='resolved-text';applyRunStyle(span,p.run);Object.assign(span.style,{left:(left+p.x)+'px',top:(Math.max(0,c.height-l.flows[c.id].height)*(cell.style?.verticalAlign==='bottom'?1:cell.style?.verticalAlign==='middle'?.5:0)+line.y+(p.run.script==='sub'?line.height*.32:p.run.script==='super'?0:Math.max(0,(line.height-p.size)/2)))+'px',fontSize:p.size+'px',lineHeight:'1',whiteSpace:'pre'});box.append(span);}}frag.append(box);}
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('width',String(l.width));svg.setAttribute('height',String(end-start));svg.setAttribute('viewBox',`0 ${start} ${l.width} ${end-start}`);svg.classList.add('resolved-borders');for(const e of l.edges){if(Math.max(e.y1,e.y2)<start||Math.min(e.y1,e.y2)>end)continue;const line=document.createElementNS(svg.namespaceURI,'line');for(const [k,v] of Object.entries({x1:e.x1,y1:e.y1,x2:e.x2,y2:e.y2,'stroke-width':e.width,stroke:e.color}))line.setAttribute(k,String(v));if(e.style==='dashed')line.setAttribute('stroke-dasharray',`${e.width*3} ${e.width*2}`);if(e.style==='dotted')line.setAttribute('stroke-dasharray',`${e.width} ${e.width*2}`);if(e.style==='double'){const offset=e.width/3;line.setAttribute('stroke-width',String(e.width/3));const other=line.cloneNode(true) as SVGLineElement;const a=e.x1===e.x2?'x':'y';for(const k of [a+'1',a+'2']){line.setAttribute(k,String(Number(line.getAttribute(k))-offset));other.setAttribute(k,String(Number(other.getAttribute(k))+offset));}svg.append(other);}svg.append(line);}frag.append(svg);return frag;}
function renderPreview(){const width=722,height=1051;const mode=el<HTMLSelectElement>('layoutMode').value as 'page'|'content'|'fixed';const l=documentLayout(doc(),{width,mode,metrics:browserMetrics}),p=paginateTable(l,height);const holder=el('pages');holder.replaceChildren();const sheetWidth=Math.max(794,l.width+72);el('printStyle').textContent=`@page {size:${sheetWidth}px 1123px;margin:0}`;
 for(const slice of p.pages){const sheet=document.createElement('section');sheet.className='print-sheet';sheet.style.width=sheetWidth+'px';sheet.style.height='1123px';sheet.dataset.page=String(slice.page);if(slice.headerHeight)sheet.append(makeFragment(l,0,slice.headerHeight));sheet.append(makeFragment(l,slice.start,slice.end));holder.append(sheet);}el('previewInfo').textContent=`${p.pages.length} page(s) · ${Math.round(l.width)} px wide. ${p.warnings.join(' ')}`;}
function showPreview(){if(!commitEdit())return;renderPreview();el('pages').hidden=false;el('previewInfo').hidden=false;grid.hidden=true;el('preview').textContent='Grid view';}
action('preview',()=>{if(grid.hidden){grid.hidden=false;el('pages').hidden=true;el('previewInfo').hidden=true;el('preview').textContent='Document preview';}else showPreview();});
el('layoutMode').addEventListener('change',()=>{if(grid.hidden)renderPreview();});
action('print',()=>{showPreview();window.print();});
window.addEventListener('beforeprint',()=>{if(grid.hidden)renderPreview();else {commitEdit();renderPreview();}});

lastMessage = startup;
render();

// Restore a newer browser snapshot only if the user has not started editing.
void recoveryStore.read().then(snapshot=>{if(!snapshot||snapshot.savedAt<=savedAt||changesDuringStartup||editor.value!==doc().cells[cellId()].text)return;const restored=deserialize(snapshot.json);session=new TableSession(restored.table);savedAt=snapshot.savedAt;lastMessage='Local recovery restored';render();}).catch(()=>{});
