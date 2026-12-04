import { execute, type Table, type Command, type Cell, type Row, type Column } from './core.js';
type Patch = {
    cells: Map<string, Cell | undefined>;
    rows?: Row[];
    columns?: Column[];
    nextId: number;
};
function diff(a: Table, b: Table): Patch { const cells = new Map<string, Cell | undefined>(); for (const key of new Set([...Object.keys(a.cells), ...Object.keys(b.cells)])) {
    const x = a.cells[key], y = b.cells[key];
    if (JSON.stringify(x) !== JSON.stringify(y))
        cells.set(key, y === undefined ? undefined : structuredClone(y));
} return { cells, rows: JSON.stringify(a.rows) === JSON.stringify(b.rows) ? undefined : structuredClone(b.rows), columns: JSON.stringify(a.columns) === JSON.stringify(b.columns) ? undefined : structuredClone(b.columns), nextId: b.nextId }; }
function apply(t: Table, p: Patch): Table { const n = { ...t, cells: { ...t.cells }, rows: p.rows ? structuredClone(p.rows) : t.rows, columns: p.columns ? structuredClone(p.columns) : t.columns, nextId: Math.max(t.nextId, p.nextId), revision: t.revision + 1 }; for (const [id, c] of p.cells) {
    if (c === undefined)
        delete n.cells[id];
    else
        Object.defineProperty(n.cells, id, { value: structuredClone(c), enumerable: true, writable: true, configurable: true });
} return n; }
export class TableSession {
    private current: Table;
    private past: {
        undo: Patch;
        redo: Patch;
    }[] = [];
    private future: {
        undo: Patch;
        redo: Patch;
    }[] = [];
    private limit: number;
    constructor(t: Table, limit = 100) { this.limit = limit; this.current = structuredClone(t); }
    get document() { return this.current; }
    get canUndo() { return this.past.length > 0; }
    get canRedo() { return this.future.length > 0; }
    execute(cmd: Command) { const a = this.current, b = execute(a, cmd); const single=cmd.type==='edit'||cmd.type==='formatText';const one=(t:Table):Patch=>({cells:new Map([[single?cmd.id:'',structuredClone(t.cells[single?cmd.id:''])]]),nextId:t.nextId});this.past.push(single?{undo:one(a),redo:one(b)}:{undo:diff(b,a),redo:diff(a,b)}); if (this.past.length > this.limit)
        this.past.shift(); this.future = []; return this.current = b; }
    undo() { const p = this.past.pop(); if (p) {
        this.current = apply(this.current, p.undo);
        this.future.push(p);
    } return this.current; }
    redo() { const p = this.future.pop(); if (p) {
        this.current = apply(this.current, p.redo);
        this.past.push(p);
    } return this.current; }
}
