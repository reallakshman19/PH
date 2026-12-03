import { useState } from 'react';
import type { Point2D } from '@/core/cad-geometry/types';
import type { SceneRect } from '@/core/cad-geometry/sourceScene';
import {
  fitPlanCalibration, insidePlan, measurePlanSpan, parsePrintedMm, planBox,
  type PlanCalibration, type PlanSpan, type PlanWitness,
} from '@/core/scaled-plan/planCalibration';

type Target = 'area'|'A'|'B'|'check';

export function usePlanCalibration(view: SceneRect) {
  const [declared,setDeclared] = useState(false);
  const [box,setBox] = useState<SceneRect|null>(null);
  const [a,setA] = useState<PlanWitness|null>(null),[b,setB] = useState<PlanWitness|null>(null);
  const [fit,setFit] = useState<PlanCalibration|null>(null);
  const [measurement,setMeasurement] = useState<{span:PlanSpan; mm:number}|null>(null);
  const [printedMm,setPrintedMm] = useState('');
  const [target,setTarget] = useState<Target|null>(null);
  const [first,setFirst] = useState<Point2D|null>(null);
  const [error,setError] = useState('');
  const [pendingMm,setPendingMm] = useState<number|null>(null);

  function cancel() { setTarget(null);setFirst(null);setError('');setPendingMm(null); }
  function start(next:Target) {
    cancel();
    if (!declared) return;
    if (next==='area') {
      setBox(null);setA(null);setB(null);setFit(null);setMeasurement(null);
    } else if (!box) {setError('Select the plan area first.');return;}
    if (next==='A'||next==='B') {
      try {setPendingMm(parsePrintedMm(printedMm));}
      catch (e) {setError(e instanceof Error ? e.message : 'Invalid printed dimension.');return;}
      setFit(null);setMeasurement(null);
      if(next==='A')setA(null);else setB(null);
    }
    if(next==='check'){if(!fit)return;setMeasurement(null);}
    setTarget(next);
  }
  function click(point: Point2D) {
    if (!declared || !target) return;
    const scope=target==='area'?view:box;
    if(!scope||!insidePlan(point,scope)){setError('Choose a point inside the selected plan area.');return;}
    setError('');
    if(!first){setFirst(point);return;}
    const span: PlanSpan=[first,point];
    try{
      if (target==='area') setBox(planBox(span,view));
      else if (target==='check'&&box&&fit) setMeasurement({span,mm:measurePlanSpan(box,fit,span)});
      else if ((target==='A'||target==='B') && pendingMm!==null) {
        if (Math.hypot(point.x-first.x,point.y-first.y)<10) throw new Error('Choose a longer printed dimension (at least 10 PDF points).');
        const witness={span,printedMm:pendingMm};
        if (target==='A')setA(witness);else setB(witness);
        setPrintedMm('');
      }
      cancel();
    } catch(e) {setError(e instanceof Error ? e.message : 'Unable to capture the plan points.');}
  }
  function verify() {
    if(!declared||!box||!a||!b||target)return;
    setFit(null);setMeasurement(null);setError('');
    try{setFit(fitPlanCalibration(box,a,b));}
    catch(e){setError(e instanceof Error ? e.message : 'Calibration was not accepted.');}
  }
  function declare(value: boolean){
    setDeclared(value);
    if(!value){cancel();setFit(null);setMeasurement(null);setA(null);setB(null);setBox(null);setPrintedMm('');}
  }

  return {declared,declare,box,a,b,fit,measurement,printedMm,setPrintedMm,target,first,error,start,click,cancel,verify};
}
