import { occupancy, type Cell, type Table } from './core.js';
export interface Measure {
    (cell: Cell, width: number): number;
}
export interface Layout {
    widths: number[];
    heights: number[];
    cells: {
        id: string;
        x: number;
        y: number;
        width: number;
        height: number;
    }[];
    width: number;
    height: number;
}
/** Pixel units for standalone view; host may supply an equivalent measure function in points. */
export function layout(t: Table, measure: Measure, availableWidth?: number, minimumWidths?: readonly number[]): Layout { const { bounds } = occupancy(t); const minima=t.columns.map((_,i)=>Math.max(24,Number.isFinite(minimumWidths?.[i])?minimumWidths![i]:24)); let widths = t.columns.map((c,i) => Math.max(minima[i],Number.isFinite(c.width)?c.width!:120)); if (availableWidth !== undefined && Number.isFinite(availableWidth) && availableWidth > 0) {
    const minSum = minima.reduce((a,b)=>a+b,0),target=Math.max(availableWidth,minSum);
    const base = widths.map((w,i)=>w-minima[i]), flex = base.reduce((a,b)=>a+b,0);
    widths = base.map((w,i)=>minima[i]+(target-minSum)*(flex?w/flex:1/widths.length));
} const heights = t.rows.map(r => Number.isFinite(r.minHeight) ? Math.max(24, r.minHeight!) : 28); const spanSum = (a: number[], start: number, end: number) => { let s = 0; for (let i = start; i <= end; i++)
    s += a[i]; return s; }; const sorted = [...bounds.values()].sort((a, b) => (a.r1 - a.r0) - (b.r1 - b.r0)); for (const b of sorted) {
    const m = measure(t.cells[b.id], spanSum(widths, b.c0, b.c1));
    const need = Number.isFinite(m) ? Math.max(0, m) : 28;
    const extra = Math.max(0, need - spanSum(heights, b.r0, b.r1));
    for (let i = b.r0; i <= b.r1; i++)
        heights[i] += extra / (b.r1 - b.r0 + 1);
} const prefix = (a: number[]) => { const p = [0]; for (const v of a)
    p.push(p[p.length - 1] + v); return p; }; const x = prefix(widths), y = prefix(heights); return { widths, heights, width: x.at(-1)!, height: y.at(-1)!, cells: [...bounds.values()].map(b => ({ id: b.id, x: x[b.c0], y: y[b.r0], width: x[b.c1 + 1] - x[b.c0], height: y[b.r1 + 1] - y[b.r0] })) }; }
