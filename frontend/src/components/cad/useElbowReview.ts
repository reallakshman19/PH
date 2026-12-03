import { useState } from 'react';
import type { Point2D } from '@/core/cad-geometry/types';
import type { SceneRect, SourceScenePath } from '@/core/cad-geometry/sourceScene';
import type { PlanCalibration } from '@/core/scaled-plan/planCalibration';
import { checkElbowTangents, pairElbowOutlines, pickElbowOutline, type ArcOutline, type ArcPair, type TangentReceipt } from '@/core/scaled-plan/elbowReview';
import { insidePlan } from '@/core/scaled-plan/planCalibration';
import { assessFlangeEnd, confirmFlangeFace, type FlangeAssessment, type FlangeEnd } from '@/core/scaled-plan/flangeReview';
import { assessProjectedFlange, type ProjectedFlangeEvidence } from '@/core/scaled-plan/projectedFlangeReview';
import { pickStraightOutline, type SelectedOutline } from '@/core/scaled-plan/straightCenterline';

type FlangeDraft={end:FlangeEnd; assessment:FlangeAssessment; confirmed:0|1|2; projected?:ProjectedFlangeEvidence};
type Draft={
  box:SceneRect; fit:PlanCalibration; paths:readonly SourceScenePath[]; flange?:FlangeDraft; first?:ArcOutline; pair?:ArcPair;
  edges:SelectedOutline[]; receipt?:TangentReceipt; kept?:boolean; error?:string;
};
export function useElbowReview(paths:readonly SourceScenePath[],fit:PlanCalibration|null,box:SceneRect|null){
  const [stored,setStored]=useState<Draft|null>(null);
  const draft=stored?.box===box&&stored.fit===fit&&stored.paths===paths?stored:null;
  function begin(){if(box&&fit)setStored({box,fit,paths,edges:[]});}
  function clear(){setStored(null);}
  function keep(){if(draft?.receipt?.verified)setStored({...draft,kept:true});}
  function beginFlange(end:FlangeEnd){
    if(!draft?.pair||!draft.receipt||draft.receipt.verified)return;
    const assessment=assessFlangeEnd(paths,draft.pair,draft.edges,draft.box,end);
    setStored({...draft,flange:{end,assessment,confirmed:0},error:undefined});
  }
  function checkProjected(){
    const f=draft?.flange;
    if(!draft?.pair||!f||f.assessment.witness)return;
    const projected=assessProjectedFlange(paths,draft.pair,draft.edges,draft.box,f.end);
    setStored({...draft,flange:{...f,projected},error:undefined});
  }
  function click(p:Point2D,scale:number){
    if(!draft)return;
    const radius=Math.min(8,4/scale);
    const flange=draft.flange,witness=flange?.assessment.witness;
    if(flange&&witness&&flange.confirmed<2){
      const side=flange.confirmed===0?'elbow':'straight';
      if(!insidePlan(p,draft.box)||!confirmFlangeFace(witness,side,p,radius)){
        setStored({...draft,error:'Select the indicated mating face, not the other face or the gap. Zoom in if needed.'});
      } else {
        setStored({...draft,flange:{...flange,confirmed:flange.confirmed===0?1:2},error:undefined});
      }
      return;
    }
    if(draft.receipt)return;
    try {
      if(!draft.pair) {
        const outline=pickElbowOutline(paths,p,draft.box,radius);
        if(!draft.first)setStored({...draft,first:outline,error:undefined});
        else setStored({...draft,pair:pairElbowOutlines(draft.first,outline,draft.box),error:undefined});
      } else {
        const outline=pickStraightOutline(paths,p,draft.box,radius);
        if(draft.edges.some(e=>e.pieceIds.some(id=>outline.pieceIds.includes(id))))throw new Error('Choose a different adjoining straight outline.');
        const edges=[...draft.edges,outline];
        setStored({...draft,edges,receipt:edges.length===4?checkElbowTangents(draft.pair,edges):undefined,error:undefined});
      }
    } catch(e) {setStored({...draft,error:e instanceof Error?e.message:'Could not use this outline.'});}
  }
  return {draft,begin,clear,keep,beginFlange,checkProjected,click,picking:Boolean(draft&&(!draft.receipt||(draft.flange?.assessment.witness&&draft.flange.confirmed<2)))};
}
