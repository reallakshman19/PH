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
  ctx.restore();
}
