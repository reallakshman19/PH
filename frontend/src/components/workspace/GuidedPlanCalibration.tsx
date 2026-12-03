import { useLayoutEffect, useRef, useState } from 'react';
import { PlanCalibrationControls } from '@/components/cad/PlanCalibrationControls';
import { usePlanCalibration } from '@/components/cad/usePlanCalibration';
import type { SourceRegion, SourceRegionCalibration } from '@/core/engineering-workspace/sourceRegions';
import type { PlanSpan } from '@/core/scaled-plan/planCalibration';

export function GuidedPlanCalibration({ region, image, pageWidth, pageHeight, onSave, onBack }:{
  region:SourceRegion; image:ImageData; pageWidth:number; pageHeight:number;
  onSave:(region:SourceRegion,witnesses:SourceRegionCalibration)=>SourceRegion; onBack:()=>void;
}) {
  const rect=region.rect;
  const canvas=useRef<HTMLCanvasElement>(null);
  const plan=usePlanCalibration(rect,{witnesses:region.calibration});
  const [record,setRecord]=useState(region);
  const [savedWitnesses,setSavedWitnesses]=useState(region.calibration);
  const [zoom,setZoom]=useState(100);
  const [saveError,setSaveError]=useState('');
  const saved=Boolean(plan.a&&plan.b&&savedWitnesses?.[0]===plan.a&&savedWitnesses[1]===plan.b);
  const sx=image.width/pageWidth, sy=image.height/pageHeight;
  const width=Math.max(1,Math.round(rect.width*sx)), height=Math.max(1,Math.round(rect.height*sy));
  useLayoutEffect(()=>{
    const source=document.createElement('canvas');
    source.width=image.width;source.height=image.height;
    source.getContext('2d')?.putImageData(image,0,0);
    canvas.current?.getContext('2d')?.drawImage(source,rect.x*sx,rect.y*sy,rect.width*sx,rect.height*sy,0,0,width,height);
  },[height,image,rect,sx,sy,width]);

  function save() {
    if (!plan.fit||!plan.a||!plan.b||plan.target)return;
    setSaveError('');
    try {
      const witnesses=[plan.a,plan.b] as const;
      setRecord(onSave(record,witnesses));
      setSavedWitnesses(witnesses);
    } catch(reason) { setSaveError(reason instanceof Error ? reason.message : 'Could not save calibration.'); }
  }
  function line(span:PlanSpan,color:string) {
    const [a,b]=span;
    return <g>
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
      <circle cx={a.x} cy={a.y} r={2} fill={color} /><circle cx={b.x} cy={b.y} r={2} fill={color} />
    </g>;
  }

  return <section aria-label="Calibrate scaled source region" className="flex min-h-0 flex-1 flex-col overflow-hidden"
    onKeyDown={event=>{if(event.key==='Escape'&&plan.target){plan.cancel();event.stopPropagation();}}}>
    <div className="max-h-[55%] shrink-0 space-y-2 overflow-auto border-b p-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="rounded border px-2 py-1" onClick={onBack}>Back to Source Regions</button>
        <strong>{region.name} · page {region.pageNumber}</strong>
        <label>Calibration zoom <select className="rounded border px-2 py-1 dark:bg-slate-900" value={zoom} onChange={e=>setZoom(Number(e.target.value))}>
          <option value={100}>Fit width</option><option value={150}>150%</option><option value={200}>200%</option>
        </select></label>
      </div>
      <PlanCalibrationControls plan={plan} onSave={save} saved={saved} />
      {saveError&&<p role="alert">{saveError}</p>}
    </div>
    <div className="min-h-0 flex-1 overflow-auto bg-slate-100 dark:bg-slate-950">
      <div className="relative mx-auto bg-white" style={{width:`${zoom}%`}}>
        <canvas ref={canvas} width={width} height={height} aria-label="Scaled region PDF reference" data-testid="scaled-region-reference"
          className="block h-auto w-full" style={{cursor:plan.target?'crosshair':'default'}}
          onClick={event=>{
            const box=event.currentTarget.getBoundingClientRect();
            if (box.width<=0||box.height<=0)return;
            plan.click({x:rect.x+(event.clientX-box.left)*rect.width/box.width,y:rect.y+(event.clientY-box.top)*rect.height/box.height});
          }} />
        <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox={`${rect.x} ${rect.y} ${rect.width} ${rect.height}`} preserveAspectRatio="none">
          {plan.a&&line(plan.a.span,'#0369a1')}
          {plan.b&&line(plan.b.span,'#9d174d')}
          {plan.measurement&&line(plan.measurement.span,'#047857')}
          {plan.first&&<circle cx={plan.first.x} cy={plan.first.y} r={3} fill="#0369a1" />}
        </svg>
      </div>
    </div>
  </section>;
}
