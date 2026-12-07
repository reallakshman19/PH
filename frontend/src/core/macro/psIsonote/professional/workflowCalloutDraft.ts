import { buildVectorCalloutPlan } from './vectorCalloutPlan';
import type { ProfessionalCalloutModel, VectorArrow } from './model';

export type CalloutDraftPatch=Partial<Pick<ProfessionalCalloutModel,'psNo'|'tag'|'note'|'confidence'|'targetPoint'|'box'|'style'>> & {headStyle?:VectorArrow['headStyle']};
export function rebuildWorkflowCallout(model:ProfessionalCalloutModel,patch:CalloutDraftPatch):ProfessionalCalloutModel{
  const next={...model,...patch};
  const style=next.style;
  const head=patch.headStyle??model.primitives.find((p):p is VectorArrow=>p.type==='arrow')?.headStyle??'filled-triangle';
  const rebuilt=buildVectorCalloutPlan(next.id,next.psNo,next.tag,next.note,next.confidence,next.targetPoint,
    {x:next.box.x,y:next.box.y,width:next.box.width},
    {width:next.box.width,fontSize:style.fontSize,isReview:style.isReview,backgroundColor:style.backgroundColor,borderColor:style.borderColor,textColor:style.textColor,leaderColor:style.leaderColor});
  return {...rebuilt,style:{...rebuilt.style,borderWidth:style.borderWidth},primitives:rebuilt.primitives.map(p=>{
    if(p.type==='arrow')return {...p,headStyle:head,width:style.borderWidth};
    if(p.type==='rectangle')return {...p,borderWidth:style.borderWidth};
    if(p.type==='line'&&p.color===rebuilt.style.leaderColor&&p.width===rebuilt.style.borderWidth)return {...p,width:style.borderWidth};
    return p;
  })};
}
