import { useState } from 'react';
import type { Point2D } from '@/core/cad-geometry/types';
import type { SceneRect, SourceScenePath } from '@/core/cad-geometry/sourceScene';
import type { PlanCalibration } from '@/core/scaled-plan/planCalibration';
import { checkElbowTangents, pairElbowOutlines, pickElbowOutline, type ArcOutline, type ArcPair, type TangentReceipt } from '@/core/scaled-plan/elbowReview';
import { pickStraightOutline, type SelectedOutline } from '@/core/scaled-plan/straightCenterline';

type Draft={
  box:SceneRect; fit:PlanCalibration; first?:ArcOutline; pair?:ArcPair;
  edges:SelectedOutline[]; receipt?:TangentReceipt; kept?:boolean; error?:string;
};
export function useElbowReview(paths:readonly SourceScenePath[],fit:PlanCalibration|null,box:SceneRect|null){
  const [stored,setStored]=useState<Draft|null>(null);
  const draft=stored?.box===box&&stored.fit===fit?stored:null;
  function begin(){if(box&&fit)setStored({box,fit,edges:[]});}
  function clear(){setStored(null);}
  function keep(){if(draft?.receipt?.verified)setStored({...draft,kept:true});}
  function click(p:Point2D,scale:number){
    if(!draft||draft.receipt)return;
    const radius=Math.min(8,4/scale);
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
  return {draft,begin,clear,keep,click,picking:Boolean(draft&&!draft.receipt)};
}
