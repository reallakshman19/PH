import type { Axis, Scale } from './manualChart';
import type { Plot } from './rasterChart';
export type Label={text:string;x:number;y:number};
export type AxisFit={axis:Axis;count:number;residual:number;ambiguous:boolean};
export function parseTick(text:string):number|null{
 const s=text.trim().replace(/−/g,'-').replace(/,/g,'').replace(/\s*[×x]\s*10\s*\^?\s*([+-]?\d+)$/i,'e$1');
 if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s))return null;
 const n=Number(s);return Number.isFinite(n)?n:null;
}
type Tick={p:number;v:number};
/** Consensus fit in graphical coordinates; an outlying OCR label does not
 * silently override a supported multi-tick calibration. */
export function fitAxis(ticks:Tick[],axis:'x'|'y',plot:Plot):AxisFit|null{
 const span=axis==='x'?plot.right-plot.left:plot.bottom-plot.top;
 if(span<=0)return null;
 const sorted=ticks.filter(t=>Number.isFinite(t.p)&&Number.isFinite(t.v)).sort((a,b)=>a.p-b.p);
 const unique=sorted.filter((t,i)=>i===0||Math.abs(t.p-sorted[i-1].p)>span*.006);
 let best:{scale:Scale;a:Tick;b:Tick;count:number;residual:number}|null=null;
 for(const scale of ['linear','log'] as const){
  const data=unique.filter(t=>scale==='linear'||t.v>0).slice(0,80);
  const f=(v:number)=>scale==='log'?Math.log(v):v;
  for(let i=0;i<data.length;i++)for(let j=i+1;j<data.length;j++){
   const a=data[i],b=data[j],dv=f(b.v)-f(a.v);
   if(Math.abs(b.p-a.p)<span*.12||dv===0)continue;
   const errors=data.map(t=>Math.abs(a.p+(f(t.v)-f(a.v))*(b.p-a.p)/dv-t.p)/span);
   const inliers=errors.filter(e=>e<.022),count=inliers.length;
   const residual=inliers.reduce((s,e)=>s+e,0)/count;
   if(!best||count>best.count||(count===best.count&&residual+1e-5<best.residual))best={scale,a,b,count,residual};
  }
 }
 if(!best||best.count<2)return null;
 const anchor=(t:Tick)=>({point:axis==='x'?{x:t.p,y:plot.bottom}:{x:plot.left,y:t.p},value:String(t.v)});
 return {axis:{label:axis.toUpperCase(),scale:best.scale,anchors:[anchor(best.a),anchor(best.b)]},count:best.count,residual:best.residual,ambiguous:best.count===2};
}
export function calibrateLabels(labels:Label[],plot:Plot){
 const x:Tick[]=[],y:Tick[]=[];
 for(const l of labels){const v=parseTick(l.text);if(v===null)continue;
  if(l.x>=plot.left-.025&&l.x<=plot.right+.025&&l.y>plot.bottom&&l.y-plot.bottom<.13)x.push({p:l.x,v});
  if(l.y>=plot.top-.025&&l.y<=plot.bottom+.025&&l.x<plot.left&&plot.left-l.x<.17)y.push({p:l.y,v});
 }
 return {x:fitAxis(x,'x',plot),y:fitAxis(y,'y',plot)};
}
