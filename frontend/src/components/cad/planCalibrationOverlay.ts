import type { usePlanCalibration } from './usePlanCalibration';
import type { PlanSpan } from '@/core/scaled-plan/planCalibration';

export function drawPlanCalibration(ctx: CanvasRenderingContext2D, plan: Pick<ReturnType<typeof usePlanCalibration>,
  'box'|'a'|'b'|'measurement'|'first'>, scale:number) {
  const r=4/scale;
  ctx.lineWidth=2/scale;
  if(plan.box) {
    const b=plan.box;
    ctx.strokeStyle='#197063';
    ctx.setLineDash([6/scale,4/scale]);ctx.strokeRect(b.x,b.y,b.width,b.height);ctx.setLineDash([]);
  }
  function span(line:PlanSpan,color:string,label:string) {
    ctx.strokeStyle=color;ctx.fillStyle=color;
    ctx.beginPath();ctx.moveTo(line[0].x,line[0].y);ctx.lineTo(line[1].x,line[1].y);ctx.stroke();
    for(const p of line){ctx.beginPath();ctx.arc(p.x,p.y,r,0,Math.PI*2);ctx.fill();}
    ctx.font=`bold ${13/scale}px system-ui`;
    ctx.fillText(label,(line[0].x+line[1].x)/2+r,(line[0].y+line[1].y)/2-r);
  }
  if(plan.a)span(plan.a.span,'#0752a1','A');
  if(plan.b)span(plan.b.span,'#6b249a','B');
  if(plan.measurement)span(plan.measurement.span,'#ad3b0b','Check');
  if(plan.first){ctx.fillStyle='#ad3b0b';ctx.beginPath();ctx.arc(plan.first.x,plan.first.y,r,0,Math.PI*2);ctx.fill();}
}
