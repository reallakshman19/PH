import { useState } from 'react';
import type { Point2D } from '@/core/cad-geometry/types';
import type { SceneRect, SourceScenePath } from '@/core/cad-geometry/sourceScene';
import type { PlanCalibration } from '@/core/scaled-plan/planCalibration';
import { pickStraightOutline, proposeStraightCenterline, type SelectedOutline, type StraightCenterline } from '@/core/scaled-plan/straightCenterline';

type Attempt = {
  fit:PlanCalibration;
  box:SceneRect;
  a?:SelectedOutline;
  b?:SelectedOutline;
  proposal?:StraightCenterline;
  accepted?:boolean;
  error?:string;
};

export function useStraightCenterline(paths:readonly SourceScenePath[], fit:PlanCalibration|null, box:SceneRect|null) {
  const [draft,setDraft] = useState<Attempt|null>(null);
  const attempt=draft?.fit===fit&&draft?.box===box?draft:null;
  const cancel=()=>setDraft(null);
  function begin() {if(fit&&box)setDraft({fit,box});}
  function click(point:Point2D,scale:number) {
    if(!attempt||attempt.proposal)return;
    try {
      const picked=pickStraightOutline(paths,point,attempt.box,Math.min(8,4/scale));
      if(!attempt.a) {setDraft({...attempt,a:picked,error:undefined});return;}
      const proposal=proposeStraightCenterline(attempt.a,picked,attempt.box);
      setDraft({...attempt,b:picked,proposal,error:undefined});
    } catch(error) {
      setDraft({...attempt,error:error instanceof Error ? error.message : 'Could not use this outline.'});
    }
  }
  const accept=()=>{if(attempt?.proposal)setDraft({...attempt,accepted:true});};
  return {attempt,begin,cancel,accept,click,picking:Boolean(attempt&&!attempt.proposal)};
}
