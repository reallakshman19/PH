import type { useStraightCenterline } from './useStraightCenterline';

export function StraightCenterlineControls({centerline,onBegin,enabled}:{
  centerline:ReturnType<typeof useStraightCenterline>; onBegin:()=>void; enabled:boolean;
}) {
  const d=centerline.attempt;
  const btn='rounded border px-2 py-1 disabled:opacity-40';
  return <div className="mt-1 space-y-1 border-t border-slate-300 pt-1 dark:border-slate-700" data-testid="straight-centerline-preview">
    <div className="flex items-center gap-2">
      <button className={btn} type="button" disabled={!enabled} onClick={onBegin}>Propose straight centerline</button>
      <button className={btn} type="button" disabled={!d?.proposal||Boolean(d.accepted)} onClick={centerline.accept}>Keep centerline preview</button>
      <button className={btn} type="button" disabled={!d} onClick={centerline.cancel}>Clear centerline</button>
    </div>
    <div className="h-12 overflow-auto">
      {!d&&<div>Calibrate the plan first. Pick two drawn outlines for one straight span.</div>}
      {d&&!d.proposal&&<div role="status">Select {d.a?'the opposite drawn outline':'the first drawn outline'}. The tool uses native straight strokes only.</div>}
      {d?.error&&<div role="alert">{d.error}</div>}
      {d?.proposal&&<div data-testid="straight-centerline-result" role="status">
        {d.accepted?'Kept for preview':'Review the two highlighted outlines'} · 2D span {(d.proposal.lengthPt*d.fit.mmPerPoint).toFixed(1)} mm · source strokes {d.a?.bandCount} + {d.b?.bandCount}.
      </div>}
    </div>
    {d?.proposal&&<details className="max-h-24 overflow-auto">
      <summary>Source evidence</summary>
      <p data-testid="straight-centerline-page-span">PDF endpoints: {d.proposal.span.map(p=>`(${p.x.toFixed(2)}, ${p.y.toFixed(2)})`).join(' to ')} pt</p>
      <p>Outline A: {d.a?.pieceIds.join(', ')}</p>
      <p>Outline B: {d.b?.pieceIds.join(', ')}</p>
    </details>}
    <div>Preview only. Does not establish pipe diameter, bends, branches, or engineering connectivity.</div>
  </div>;
}
