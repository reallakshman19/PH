import { MAX_TANGENT_GAP_PT, MAX_TANGENT_ANGLE_DEG } from '@/core/scaled-plan/elbowReview';
import type { useElbowReview } from './useElbowReview';

export function ElbowReviewControls({review,enabled,onBegin}:{
  review:ReturnType<typeof useElbowReview>;enabled:boolean;onBegin:()=>void;
}){
  const d=review.draft,r=d?.receipt,f=d?.flange,w=f?.assessment.witness,p=f?.projected;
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
    {r&&!r.verified&&<details data-testid="flange-review">
      <summary>Review drawn flanges</summary>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={()=>review.beginFlange('start')}>Check flange at blue end</button>
        <button type="button" className={btn} onClick={()=>review.beginFlange('end')}>Check flange at violet end</button>
      </div>
      <div aria-live="polite" data-testid="flange-receipt">
        {f&&!w&&<>Unresolved: {f.assessment.reason}</>}
        {f&&w&&f.confirmed<2&&<>Select the {f.confirmed===0?'blue elbow-side':'orange straight-side'} mating face.</>}
        {f&&w&&f.confirmed===2&&<>Confirmed 2D flange connector · mating faces {w.matingGap.toFixed(2)} PDF pt apart. Elbow centerline remains unresolved.</>}
      </div>
      {f&&!w&&<button type="button" className={btn} onClick={review.checkProjected}>Check projected outlines</button>}
      {p&&<div data-testid="projected-flange-evidence" className="max-h-32 overflow-auto">
        <div role="status">{p.reason} {p.rims.length} candidate outlines · {p.pairs.length} matching pairs. Connector unresolved.</div>
        {p.rims.length>0&&<details><summary>Projected source evidence</summary>
          <div>{p.rims.map(r=>r.id).join(' · ')}</div>
          <ul>{p.pairs.map(({first,second,minOffset,maxOffset})=><li key={first.id+'|'+second.id}>
            {first.id} / {second.id}: {minOffset.toFixed(2)}–{maxOffset.toFixed(2)} PDF pt projected offset.
          </li>)}</ul>
        </details>}
      </div>}
      {f&&w&&<details className="max-h-24 overflow-auto"><summary>Flange source evidence</summary>
        <div>Elbow-side face: {w.elbow.face.id}</div>
        <div>Straight-side face: {w.straight.face.id}</div>
        <div>Elbow shoulders: {w.elbow.shoulderIds.join(', ')}</div>
        <div>Straight shoulders: {w.straight.shoulderIds.join(', ')}</div>
        <div>Adjacent straight source strokes: {w.touchingOutlines.join(', ')}</div>
      </details>}
    </details>}
    <div>No gap bridging, CAD writes, or physical fitting size inferred.</div>
  </div>;
}
