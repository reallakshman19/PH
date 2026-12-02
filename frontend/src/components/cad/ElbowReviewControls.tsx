import { MAX_TANGENT_GAP_PT, MAX_TANGENT_ANGLE_DEG } from '@/core/scaled-plan/elbowReview';
import type { useElbowReview } from './useElbowReview';

export function ElbowReviewControls({review,enabled,onBegin}:{
  review:ReturnType<typeof useElbowReview>;enabled:boolean;onBegin:()=>void;
}){
  const d=review.draft,r=d?.receipt;
  const btn='rounded border px-2 py-1 disabled:opacity-40';
  return <div className="mt-1 space-y-1 border-t border-slate-300 pt-1 dark:border-slate-700" data-testid="elbow-review">
    <div className="flex flex-wrap gap-2">
      <button type="button" className={btn} disabled={!enabled} onClick={onBegin}>Review elbow</button>
      <button type="button" className={btn} disabled={!r?.verified||Boolean(d?.kept)} onClick={review.keep}>Keep elbow preview</button>
      <button type="button" className={btn} disabled={!d} onClick={review.clear}>Clear elbow review</button>
    </div>
    <div className="h-12 overflow-auto" aria-live="polite">
      {!d&&<div>Check two curved outlines and four adjoining straight outlines.</div>}
      {d&&!d.pair&&<div>Select {d.first?'the opposite curved outline':'the first curved outline'}.</div>}
      {d?.pair&&!r&&<div data-testid="elbow-pair-ready">The curves agree. Select both straight edges on each side of the bend ({d.edges.length}/4).</div>}
      {d?.error&&<div role="alert">{d.error}</div>}
      {r&&<div data-testid="elbow-receipt">{r.verified?(d.kept?'Kept for preview':'Elbow candidate ready for review'):'Unresolved: no elbow centerline shown'} · worst tangent gap {r.maxGap.toFixed(2)} pt ({MAX_TANGENT_GAP_PT} max) · worst angle {r.maxAngle.toFixed(1)}° ({MAX_TANGENT_ANGLE_DEG}° max).</div>}
    </div>
    {d?.pair&&<details className="max-h-28 overflow-auto"><summary>Elbow source evidence</summary>
      <div>Two curve centers differ by {d.pair.centerError.toFixed(2)} pt. Radial residuals: {d.pair.outlines.map(a=>a.residual.toFixed(2)).join(' / ')} pt.</div>
      <div>Curves: {d.pair.outlines.map(a=>`${a.id} (${a.source})`).join(' · ')}</div>
      {r&&<div>Tangent gaps A start/end, B start/end: {r.byEnd.map(t=>t.gap.toFixed(2)).join(' / ')} pt.</div>}
    </details>}
    <div>No gap bridging, CAD writes, or physical fitting size inferred.</div>
  </div>;
}
