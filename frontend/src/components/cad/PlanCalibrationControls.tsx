import type { usePlanCalibration } from './usePlanCalibration';

export function PlanCalibrationControls({ plan, onSave, saved }: {plan:ReturnType<typeof usePlanCalibration>;onSave?:()=>void;saved?:boolean}) {
  const btn='rounded border px-2 py-1 disabled:opacity-40';
  const prompt=plan.target==='area'?'opposite corners of the scaled plan region'
    : plan.target==='check'?'the two points to measure':'the ends of the printed dimension, at its witness marks';
  return (
    <section className="space-y-1 border-t border-slate-300 pt-1 dark:border-slate-700" data-testid="scaled-plan-calibration">
      <div className="font-semibold">Scaled plan · check the drawn scale against printed dimensions</div>
      {plan.fixed
        ? <p>Use two nearly perpendicular printed dimensions within this saved rectangle. Their scales must agree within 2%.</p>
        : <label className="flex items-center gap-1"><input type="checkbox" checked={plan.declared} onChange={e=>plan.declare(e.target.checked)} />I verified this is one scaled plan view, not an NTS schematic or detail.</label>}
      <div className="flex flex-wrap items-center gap-2">
        {!plan.fixed&&<button type="button" className={btn} disabled={!plan.declared} onClick={()=>plan.start('area')}>{plan.box?'Redraw plan area':'Select plan area'}</button>}
        <label>Printed mm <input className="w-24 rounded border px-1 py-0.5" inputMode="decimal" value={plan.printedMm} aria-label="Printed dimension in mm" onChange={e=>plan.setPrintedMm(e.target.value)} /></label>
        <button type="button" className={btn} disabled={!plan.box} onClick={()=>plan.start('A')}>Capture dimension A</button>
        <button type="button" className={btn} disabled={!plan.box} onClick={()=>plan.start('B')}>Capture dimension B</button>
        <button type="button" className={btn} disabled={!plan.a||!plan.b||Boolean(plan.target)} onClick={plan.verify}>Check calibration</button>
        <button type="button" className={btn} disabled={!plan.fit} onClick={()=>plan.start('check')}>Measure 2D distance</button>
        <button type="button" className={btn} disabled={!plan.target} onClick={plan.cancel}>Cancel capture</button>
        {onSave&&<button type="button" className={btn} disabled={!plan.fit||Boolean(plan.target)||saved} onClick={onSave}>{saved?'Calibration saved':'Save calibration'}</button>}
      </div>
      <div className="overflow-x-auto whitespace-nowrap" data-testid="plan-calibration-witnesses">A: {plan.a?`${plan.a.printedMm} mm`:'not captured'} · B: {plan.b?`${plan.b.printedMm} mm`:'not captured'}{plan.target?` · Click ${prompt} (${plan.first?'1':'0'}/2).`:''}</div>
      <div className="h-12 overflow-auto">
      {plan.error && <div role="alert">{plan.error}</div>}
      {plan.fit && <div role="status" data-testid="plan-calibration-result">Calibrated region: 1:{plan.fit.scaleDenominator.toFixed(2)} equivalent · A {plan.fit.witnessMmPerPoint[0].toFixed(4)} / B {plan.fit.witnessMmPerPoint[1].toFixed(4)} mm/pt · {plan.fit.differencePercent.toFixed(2)}% disagreement · angle {plan.fit.includedAngleDegrees.toFixed(1)}°.</div>}
      {plan.measurement && <div data-testid="plan-distance-result">2D distance: {plan.measurement.mm.toFixed(1)} mm (preview)</div>}
      </div>
      <div>Measure only inside this area. No elevations, pipe routes, or Takeoff quantities are inferred.
        {plan.fixed && ' Save calibration, then use Save Project to keep the witness dimensions.'}</div>
    </section>
  );
}
