import type { VectorCurve } from './vectorChart';
import type { Plot } from './rasterChart';
import type { Label } from './autoCalibration';
export type Point = { x: number; y: number };
export type Scale = 'linear' | 'log';
export type Anchor = { point: Point; value: string };
export type Axis = { label: string; scale: Scale; multiplier?: number; anchors: [Anchor | null, Anchor | null] };
export type Sample = { id: number; point: Point; series: string; overrideX?: string; overrideY?: string; method?: 'vector' | 'raster' | 'manual' | 'interpolated'; curveId?: string; yAxis?: 'left'|'right'; located?: boolean; category?: string; basePoint?: Point; pieShare?: number; batchId?: string; queryAxis?: 'x'|'y'; queryValue?: number; warning?: string };
export type ChartDraft = { x: Axis; y: Axis; yRight?: Axis; samples: Sample[]; extraction?: ChartExtraction };
export type ChartExtraction={vectors?:VectorCurve[];rasters?:VectorCurve[];plot?:Plot|null;labels?:Label[];names?:Record<string,string>;bridgeGaps?:boolean};
export function newChartDraft(): ChartDraft {
  return { x: { label: 'X', scale: 'linear', anchors: [null, null] }, y: { label: 'Y', scale: 'linear', anchors: [null, null] }, samples: [] };
}
function finite(s: string): number | null {
  if (!s.trim()) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
export function axisValue(axis: Axis, fraction: number): number | null {
  const [a,b] = axis.anchors;
  if (!a || !b || !Number.isFinite(fraction)) return null;
  const low = finite(a.value), high = finite(b.value);
  if (low === null || high === null || low === high) return null;
  if (axis.scale === 'log' && (low <= 0 || high <= 0)) return null;
  const v = axis.scale === 'log' ? Math.exp(Math.log(low) + fraction * (Math.log(high) - Math.log(low))) : low + fraction * (high-low);
  const multiplier=axis.multiplier??1;
  if(!Number.isFinite(multiplier)||multiplier<=0)return null;
  const physical=v*multiplier;
  return Number.isFinite(physical) ? physical : null;
}
/** Coordinates use the original crop, normalized to [0,1]. The two axis
 * directions define an affine basis even when the scan is rotated/skewed. */
export function recoverPoint(draft: ChartDraft, p: Point): { x: number | null; y: number | null } {
  const [a,b] = draft.x.anchors, [c,d] = draft.y.anchors;
  if (!a || !b || !c || !d) return { x: null, y: null };
  const ux=b.point.x-a.point.x, uy=b.point.y-a.point.y;
  const vx=d.point.x-c.point.x, vy=d.point.y-c.point.y;
  const det=ux*vy-uy*vx;
  const norm=Math.hypot(ux,uy)*Math.hypot(vx,vy);
  if (!norm || Math.abs(det)/norm < 1e-6) return { x: null, y: null };
  return {
    x: axisValue(draft.x, ((p.x-a.point.x)*vy-(p.y-a.point.y)*vx)/det),
    y: axisValue(draft.y, (ux*(p.y-c.point.y)-uy*(p.x-c.point.x))/det),
  };
}
export function sampleValues(draft: ChartDraft, s: Sample) {
  const active=s.yAxis==='right'?{...draft,y:draft.yRight??{label:'Y right',scale:'linear' as const,anchors:[null,null] as [null,null]}}:draft;
  const v = s.located===false||s.pieShare!==undefined?{x:null,y:null}:recoverPoint(active,s.point);
  if(s.basePoint&&s.located!==false){const base=recoverPoint(active,s.basePoint);const delta=v.y!==null&&base.y!==null?v.y-base.y:null;v.y=delta!==null&&Number.isFinite(delta)?delta:null;}
  return { x: s.overrideX === undefined ? v.x : finite(s.overrideX), y: s.overrideY === undefined ? v.y : finite(s.overrideY) };
}
export function formatValue(v: number | null): string {
  // Match numeric XLSX output: use the shortest text that round-trips to v.
  return v === null || !Number.isFinite(v) ? '' : v.toString();
}
function csvText(value: string): string {
  // Avoid spreadsheet formula execution in user-entered headers/series names.
  const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value;
  return '"' + safe.replace(/"/g,'""') + '"';
}
export function chartCsv(draft: ChartDraft): string {
  const dual=draft.samples.some(s=>s.yAxis==='right');
  const categorical=draft.samples.some(s=>s.category!==undefined);
  const pie=draft.samples.some(s=>s.pieShare!==undefined),warned=draft.samples.some(s=>s.warning);
  return [[csvText('Series'),csvText(draft.x.label || 'X'),csvText(draft.y.label || 'Y'),...(dual?[csvText(draft.yRight?.label||'Y right')]:[]),...(categorical?[csvText('Category')]:[]),...(pie?[csvText('Pie share (%)')]:[]),csvText('Method'),...(warned?[csvText('Warning')]:[])].join(','),
    ...draft.samples.map(s => { const v=sampleValues(draft,s); return [csvText(s.series),formatValue(v.x),s.yAxis==='right'?'':formatValue(v.y),...(dual?[s.yAxis==='right'?formatValue(v.y):'']:[]),...(categorical?[csvText(s.category??'')]:[]),...(pie?[formatValue(s.pieShare??null)]:[]),csvText(s.method??'manual'),...(warned?[csvText(s.warning??'')]:[])].join(','); })
  ].join('\r\n')+'\r\n';
}
