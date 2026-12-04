import {compactRuns, runsFor, editRuns, formatRuns, type TextRun, type RunStyle} from "./content.js";
/** Standalone table kernel. No UI, OCR or evidence dependencies. */
export type ID = string;
export interface Column {
    id: ID;
    width?: number;
}
export interface Row {
    id: ID;
    minHeight?: number;
    role?: 'header' | 'body';
}
export interface Cell {
    id: ID;
    rowId: ID;
    columnId: ID;
    rowSpan: number;
    colSpan: number;
    text: string;
    runs?: TextRun[];
    style?: CellStyle;
}
export type BorderStyle = 'none'|'single'|'dashed'|'dotted'|'double';
export interface CellBorder { width:number; color:string; style?:BorderStyle }
export type CellSide = 'top'|'right'|'bottom'|'left';
export interface CellStyle {
    bold?: boolean;
    align?: 'left' | 'center' | 'right' | 'justify';
    verticalAlign?: 'top'|'middle'|'bottom';
    padding?: number;
    borders?: Partial<Record<CellSide, CellBorder>>;
    textStyle?: import('./content.js').RunStyle;
    background?: string;
    border?: CellBorder;
}
export interface Table {
    schemaVersion: 1;
    id: ID;
    revision: number;
    nextId: number;
    rows: Row[];
    columns: Column[];
    cells: Record<ID, Cell>;
    recovered: Recovered[];
}
export interface Recovered {
    reason: string;
    payload: unknown;
}
export interface Rect {
    r0: number;
    c0: number;
    r1: number;
    c1: number;
}
export interface Bounds extends Rect {
    id: ID;
}
const MAX_CELLS = 100000;
const own = (o: object, k: string) => Object.hasOwn(o, k);
const int = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);
const clone = <T>(v: T): T => structuredClone(v);
function newTableId(): string { const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16)); return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); }
function size(r: number, c: number) { if (!int(r) || !int(c) || r < 1 || c < 1 || r * c > MAX_CELLS)
    throw new RangeError('Table dimensions exceed the supported 100,000 logical cells. Existing work is unchanged.'); }
function next(t: Table, p: string) { let id: string; do {
    id = p + (t.nextId++);
} while (own(t.cells, id) || (p !== 'c' && (t.rows.some(r => r.id === id) || t.columns.some(c => c.id === id)))); return id; }
function add(t: Table, r: number, c: number, text = '') { const id = next(t, 'c'); t.cells[id] = { id, rowId: t.rows[r].id, columnId: t.columns[c].id, rowSpan: 1, colSpan: 1, text }; return id; }
export function createTable(r = 5, c = 4): Table { size(r, c); const t: Table = { schemaVersion: 1, id: newTableId(), revision: 0, nextId: 1, rows: [], columns: [], cells: Object.create(null), recovered: [] }; for (let i = 0; i < r; i++)
    t.rows.push({ id: next(t, 'r') }); for (let i = 0; i < c; i++)
    t.columns.push({ id: next(t, 'k') }); fill(t); return t; }
export function occupancy(t: Table, allowHoles = false) { size(t.rows.length, t.columns.length); const ri = new Map(t.rows.map((v, i) => [v.id, i])), ci = new Map(t.columns.map((v, i) => [v.id, i])); if (t.rows.some(r => typeof r.id !== 'string') || t.columns.some(c => typeof c.id !== 'string') || ri.size !== t.rows.length || ci.size !== t.columns.length)
    throw Error('Duplicate row or column identity'); const grid: (ID | null)[][] = t.rows.map(() => t.columns.map(() => null)); const bounds = new Map<ID, Bounds>(); for (const [key, v] of Object.entries(t.cells)) {
    const r = ri.get(v.rowId), c = ci.get(v.columnId);
    if (key !== v.id || r === undefined || c === undefined || !int(v.rowSpan) || !int(v.colSpan) || v.rowSpan < 1 || v.colSpan < 1 || r + v.rowSpan > grid.length || c + v.colSpan > t.columns.length || typeof v.text !== 'string')
        throw Error('Invalid cell ' + key);
    const b = { id: key, r0: r, c0: c, r1: r + v.rowSpan - 1, c1: c + v.colSpan - 1 };
    bounds.set(key, b);
    for (let y = b.r0; y <= b.r1; y++)
        for (let x = b.c0; x <= b.c1; x++) {
            if (grid[y][x] !== null)
                throw Error('Overlapping cell ' + key);
            grid[y][x] = key;
        }
} if (!allowHoles && grid.some(r => r.some(v => v === null)))
    throw Error('Missing cell'); return { grid, bounds }; }
function fill(t: Table) { const { grid } = occupancy(t, true); for (let r = 0; r < grid.length; r++)
    for (let c = 0; c < grid[r].length; c++)
        if (grid[r][c] === null)
            add(t, r, c); }
function rect(t: Table, a: Rect): Rect { if (![a.r0, a.r1, a.c0, a.c1].every(int))
    throw Error('Invalid selection'); const b = { r0: Math.min(a.r0, a.r1), r1: Math.max(a.r0, a.r1), c0: Math.min(a.c0, a.c1), c1: Math.max(a.c0, a.c1) }; if (b.r0 < 0 || b.c0 < 0 || b.r1 >= t.rows.length || b.c1 >= t.columns.length)
    throw Error('Selection outside table'); return b; }
export function expandSelection(t: Table, a: Rect): Rect { const b = rect(t, a), { grid, bounds } = occupancy(t); let changed = true; while (changed) {
    changed = false;
    for (let r = b.r0; r <= b.r1; r++)
        for (let c = b.c0; c <= b.c1; c++) {
            const o = bounds.get(grid[r][c]!)!;
            const n = { r0: Math.min(b.r0, o.r0), c0: Math.min(b.c0, o.c0), r1: Math.max(b.r1, o.r1), c1: Math.max(b.c1, o.c1) };
            if (n.r0 !== b.r0 || n.c0 !== b.c0 || n.r1 !== b.r1 || n.c1 !== b.c1) {
                Object.assign(b, n);
                changed = true;
            }
        }
} return b; }
export type Command = {
    type: 'edit';
    id: ID;
    text: string;
} | {
    type: 'formatText';
    id: ID; start:number; end:number; style:RunStyle;
} | {
    type: 'setHeaderRows'; count:number;
} | {
    type: 'style';
    range: Rect;
    style: CellStyle;
} | {
    type: 'insertRow' | 'insertColumn' | 'deleteRow' | 'deleteColumn';
    index: number;
} | {
    type: 'merge';
    range: Rect;
} | {
    type: 'split';
    id: ID;
} | {
    type: 'resizeColumn';
    index: number;
    width: number;
} | {
    type: 'resizeRow';
    index: number;
    height: number;
} | {
    type: 'paste';
    r: number;
    c: number;
    values: string[][];
};
function get(t: Table, id: ID) { if (!own(t.cells, id))
    throw Error('Cell no longer exists'); return t.cells[id]; }
function axis(t: Table, kind: 'row' | 'column', insert: boolean, index: number) { const arr = kind === 'row' ? t.rows : t.columns; const count = arr.length; if (!int(index) || index < 0 || index > (insert ? count : count - 1))
    throw Error('Index outside table'); if (!insert && count === 1) {
    for (const v of Object.values(t.cells))
        {v.text = ''; delete v.runs;}
    return;
} size(t.rows.length + (kind === 'row' ? (insert ? 1 : -1) : 0), t.columns.length + (kind === 'column' ? (insert ? 1 : -1) : 0)); const { bounds } = occupancy(t); if (insert)
    arr.splice(index, 0, { id: next(t, kind === 'row' ? 'r' : 'k'), ...(kind==='row'&&index>0&&t.rows[index-1]?.role==='header'&&t.rows[index]?.role==='header'?{role:'header' as const}:{}) });
else
    arr.splice(index, 1); for (const v of Object.values(t.cells)) {
    const b = bounds.get(v.id)!;
    const start = kind === 'row' ? b.r0 : b.c0, end = kind === 'row' ? b.r1 : b.c1, span = kind === 'row' ? 'rowSpan' : 'colSpan', anchor = kind === 'row' ? 'rowId' : 'columnId';
    if (insert) {
        if (index > start && index <= end)
            v[span]++;
    }
    else if (index >= start && index <= end) {
        if (v[span] === 1)
            delete t.cells[v.id];
        else {
            v[span]--;
            if (index === start)
                v[anchor] = arr[index].id;
        }
    }
} fill(t); }
export function execute(input: Table, cmd: Command): Table {
    // A content-only command cannot alter occupancy. Copy just the changed cell and index.
    if(cmd.type==='edit'||cmd.type==='formatText'){const v={...get(input,cmd.id)};if(cmd.type==='edit'){if(v.runs)v.runs=editRuns(v.text,v.runs,cmd.text);v.text=cmd.text;}else v.runs=formatRuns(v.text,v.runs,cmd.start,cmd.end,cmd.style);return {...input,cells:{...input.cells,[cmd.id]:v},revision:input.revision+1};}
    const t = clone(input); switch (cmd.type) {
    case 'setHeaderRows': {const n=Math.max(0,Math.min(t.rows.length,Math.trunc(cmd.count)||0));t.rows.forEach((r,i)=>r.role=i<n?'header':'body');break;}
    case 'style': {
        const b = expandSelection(t, cmd.range), { grid } = occupancy(t), ids = new Set<ID>();
        for (let r = b.r0; r <= b.r1; r++)
            for (let c = b.c0; c <= b.c1; c++)
                ids.add(grid[r][c]!);
        for (const id of ids) {
            const v = get(t, id);
            v.style = { ...v.style, ...cmd.style };
        }
        break;
    }
    case 'insertRow':
        axis(t, 'row', true, cmd.index);
        break;
    case 'insertColumn':
        axis(t, 'column', true, cmd.index);
        break;
    case 'deleteRow':
        axis(t, 'row', false, cmd.index);
        break;
    case 'deleteColumn':
        axis(t, 'column', false, cmd.index);
        break;
    case 'merge': {
        const b = expandSelection(t, cmd.range), { grid } = occupancy(t), ids = new Set<ID>();
        for (let r = b.r0; r <= b.r1; r++)
            for (let c = b.c0; c <= b.c1; c++)
                ids.add(grid[r][c]!);
        const anchor = get(t, grid[b.r0][b.c0]!);
        const members=[...ids].map(id=>get(t,id)).filter(v=>v.text!=='');
        if(members.some(v=>v.runs||v.style?.bold)){anchor.runs=compactRuns(members.flatMap((v,i)=>[...(i?[{text:'\n'}]:[]),...runsFor(v.text,v.runs).map(r=>({bold:v.style?.bold??false,...r}))]));}
        anchor.text = members.map(v=>v.text).join('\n');
        anchor.rowSpan = b.r1 - b.r0 + 1;
        anchor.colSpan = b.c1 - b.c0 + 1;
        for (const id of ids)
            if (id !== anchor.id)
                delete t.cells[id];
        break;
    }
    case 'split': {
        const v = get(t, cmd.id);
        v.rowSpan = 1;
        v.colSpan = 1;
        fill(t);
        break;
    }
    case 'resizeColumn':
        if (!t.columns[cmd.index] || !Number.isFinite(cmd.width))
            throw Error('Invalid width');
        t.columns[cmd.index].width = Math.max(24, Math.min(2000, cmd.width));
        break;
    case 'resizeRow':
        if (!t.rows[cmd.index] || !Number.isFinite(cmd.height))
            throw Error('Invalid height');
        t.rows[cmd.index].minHeight = Math.max(18, Math.min(2000, cmd.height));
        break;
    case 'paste': {
        if (!int(cmd.r) || !int(cmd.c) || cmd.r < 0 || cmd.c < 0)
            throw Error('Invalid paste location');
        const nc = cmd.values.reduce((n, v) => Math.max(n, v.length), 0);
        if (!cmd.values.length || !nc)
            break;
        size(Math.max(t.rows.length, cmd.r + cmd.values.length), Math.max(t.columns.length, cmd.c + nc));
        while (t.rows.length < cmd.r + cmd.values.length)
            t.rows.push({ id: next(t, 'r') });
        while (t.columns.length < cmd.c + nc)
            t.columns.push({ id: next(t, 'k') });
        fill(t);
        const { grid } = occupancy(t);
        const touched = new Map<ID, string[]>();
        cmd.values.forEach((row, y) => row.forEach((v, x) => { const id = grid[cmd.r + y][cmd.c + x]!; const a = touched.get(id) ?? []; a.push(v); touched.set(id, a); }));
        for (const [id, values] of touched)
            {const v=get(t,id);v.text=values.join('\n');delete v.runs;}
        break;
    }
    default: throw Error('Unknown command');
} occupancy(t); t.revision = input.revision + 1; return t; }
/** Recover malformed imported cells without discarding their original payload. */
export function recover(raw: unknown): {
    table: Table;
    messages: string[];
} { if (!raw || typeof raw !== 'object')
    throw Error('Not a table object'); const o = raw as Partial<Table>; if (!Array.isArray(o.rows) || !Array.isArray(o.columns) || !o.cells || typeof o.cells !== 'object')
    throw Error('Not a recognized table'); size(o.rows.length, o.columns.length); const t = createTable(o.rows.length, o.columns.length); t.cells = Object.create(null); t.recovered = Array.isArray(o.recovered) ? clone(o.recovered) : []; t.id = typeof o.id === 'string' ? o.id : t.id; const messages: string[] = []; const note = (reason: string, payload: unknown) => { t.recovered.push({ reason, payload: clone(payload) }); messages.push(reason); }; const rowMap = new Map<string, number>(), colMap = new Map<string, number>(); o.rows.forEach((r, i) => { if (r && typeof r.id === 'string' && !rowMap.has(r.id))
    rowMap.set(r.id, i);
else
    note('Invalid or duplicate row identity', r); if (r && typeof r.minHeight === 'number' && Number.isFinite(r.minHeight))
    t.rows[i].minHeight = Math.max(18, Math.min(2000, r.minHeight)); if (r?.role === 'header')
    t.rows[i].role = 'header'; }); o.columns.forEach((c, i) => { if (c && typeof c.id === 'string' && !colMap.has(c.id))
    colMap.set(c.id, i);
else
    note('Invalid or duplicate column identity', c); if (c && typeof c.width === 'number' && Number.isFinite(c.width))
    t.columns[i].width = Math.max(24, Math.min(2000, c.width)); }); const used = t.rows.map(() => t.columns.map(() => false)); for (const v of Object.values(o.cells)) {
    if (!v || typeof v !== 'object') {
        note('Unreadable cell', v);
        continue;
    }
    const r = rowMap.get(v.rowId), c = colMap.get(v.columnId);
    if (r === undefined || c === undefined) {
        note('Orphaned cell', v);
        continue;
    }
    const rs = Math.max(1, Math.min(t.rows.length - r, int(v.rowSpan) ? v.rowSpan : 1)), cs = Math.max(1, Math.min(t.columns.length - c, int(v.colSpan) ? v.colSpan : 1));
    let collision = false;
    for (let y = r; y < r + rs; y++)
        for (let x = c; x < c + cs; x++)
            if (used[y][x])
                collision = true;
    if (collision) {
        note('Overlapping cell retained in recovery', v);
        continue;
    }
    const id = add(t, r, c, typeof v.text === 'string' ? v.text : String(v.text ?? ''));
    const cell = t.cells[id];
    cell.rowSpan = rs;
    cell.colSpan = cs;
    if(Array.isArray(v.runs)){cell.runs=runsFor(cell.text,v.runs);if(v.runs.map(r=>r?.text).join('')!==cell.text)note('Rich content mismatch retained',v);}
    if (v.style && typeof v.style === 'object')
        cell.style = clone(v.style);
    if (rs !== v.rowSpan || cs !== v.colSpan)
        note('Cell span repaired', v);
    for (let y = r; y < r + rs; y++)
        for (let x = c; x < c + cs; x++)
            used[y][x] = true;
} fill(t); return { table: t, messages }; }
export function serialize(t: Table): string { return JSON.stringify(t, null, 2); }
export function deserialize(s: string): {
    table: Table;
    messages: string[];
} { const raw = JSON.parse(s); if (raw?.schemaVersion !== 1)
    throw Error('Unsupported table project version'); try {
    occupancy(raw);
    if (!Array.isArray(raw.recovered) || !int(raw.nextId) || raw.nextId < 1 || !int(raw.revision) || raw.revision < 0 || typeof raw.id !== 'string')
        throw Error('Invalid metadata');
    const messages:string[]=[];
    for(const v of Object.values(raw.cells) as Cell[]){if(v.runs!==undefined){const normalized=runsFor(v.text,v.runs);if(!Array.isArray(v.runs)||v.runs.map(r=>r?.text).join('')!==v.text){raw.recovered.push({reason:'Rich content mismatch retained',payload:structuredClone(v)});messages.push('Rich content mismatch; plain text restored');}v.runs=normalized;}}
    return { table: raw, messages };
}
catch {
    return recover(raw);
} }
export function fromMatrix(values: string[][]): Table { const t = createTable(Math.max(1, values.length), values.reduce((n, v) => Math.max(n, v.length), 1)); const { grid } = occupancy(t); values.forEach((r, y) => r.forEach((v, x) => { t.cells[grid[y][x]!].text = v; })); return t; }
export function toMatrix(t: Table): string[][] { const { grid, bounds } = occupancy(t); return grid.map((row, r) => row.map((id, c) => { const b = bounds.get(id!)!; return b.r0 === r && b.c0 === c ? t.cells[id!].text : ''; })); }
