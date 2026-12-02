import type { PlanSpan } from '@/core/scaled-plan/planCalibration';
import type { useStraightCenterline } from './useStraightCenterline';

export function drawStraightCenterline(
  ctx:CanvasRenderingContext2D,draft:ReturnType<typeof useStraightCenterline>['attempt'],scale:number,
) {
  if(!draft?.a)return;
  const paint=([a,b]:PlanSpan,color:string,width:number,dash:number[]=[])=>{
    ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);
    ctx.strokeStyle=color;ctx.lineWidth=width/scale;ctx.setLineDash(dash.map(n=>n/scale));ctx.stroke();
  };
  if(!draft.proposal){paint(draft.a.span,'#1563ce',2);return;}
  paint(draft.proposal.outlines[0],'#1563ce',2);
  paint(draft.proposal.outlines[1],'#7132a0',2);
  paint(draft.proposal.span,draft.accepted?'#047558':'#a34400',2.8,draft.accepted?[]:[6,4]);
  ctx.setLineDash([]);
}
