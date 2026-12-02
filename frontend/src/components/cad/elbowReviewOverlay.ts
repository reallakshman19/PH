import { arcPoint } from '@/core/scaled-plan/elbowReview';
import type { useElbowReview } from './useElbowReview';

export function drawElbowReview(ctx:CanvasRenderingContext2D,d:ReturnType<typeof useElbowReview>['draft'],scale:number){
  if(!d?.first)return;
  const paintArc=(arc:{center:{x:number;y:number};radius:number;start:number;end:number},color:string,width=2)=>{
    ctx.beginPath();ctx.arc(arc.center.x,arc.center.y,arc.radius,arc.start,arc.end);
    ctx.strokeStyle=color;ctx.lineWidth=width/scale;ctx.stroke();
  };
  ctx.save();
  paintArc(d.first,'#1563ce');
  if(d.pair)paintArc(d.pair.outlines[1],'#7132a0');
  ctx.strokeStyle='#b45309';ctx.lineWidth=1.9/scale;
  for(const e of d.edges){ctx.beginPath();ctx.moveTo(e.span[0].x,e.span[0].y);ctx.lineTo(e.span[1].x,e.span[1].y);ctx.stroke();}
  if(d.pair&&d.receipt?.verified){
    ctx.setLineDash(d.kept?[]:[6/scale,4/scale]);paintArc(d.pair,d.kept?'#047558':'#a34400',2.8);
  }
  if(d.pair&&d.receipt&&!d.receipt.verified) {
    for(const [angle,color] of [[d.pair.start,'#1563ce'],[d.pair.end,'#7132a0']] as const) {
      const p=arcPoint(d.pair,angle);ctx.beginPath();ctx.arc(p.x,p.y,3/scale,0,2*Math.PI);
      ctx.fillStyle=color;ctx.fill();
    }
  }
  const f=d.flange,w=f?.assessment.witness;
  if(w&&f)for(const [i,side] of (['elbow','straight'] as const).entries()){
    const [a,b]=w[side].face.span;
    ctx.setLineDash(f.confirmed>i?[]:[3/scale,3/scale]);
    ctx.strokeStyle=i===0?'#1563ce':'#b45309';ctx.lineWidth=2/scale;
    ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
  }
  if(f?.projected){
    ctx.setLineDash([4/scale,3/scale]);ctx.lineWidth=2/scale;ctx.strokeStyle='#c026d3';
    for(const rim of f.projected.rims){
      const [first,...rest]=rim.trace;
      ctx.beginPath();ctx.moveTo(first.x,first.y);for(const q of rest)ctx.lineTo(q.x,q.y);ctx.stroke();
    }
  }
  ctx.restore();
}
