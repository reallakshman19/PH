import type { Axis, Scale } from './manualChart';
import type { Plot } from './rasterChart';
export type Label={text:string;x:number;y:number};
export type AxisFit={axis:Axis;count:number;residual:number;ambiguous:boolean};
export function parseTick(text:string):number|null{
 const raw=text.trim().replace(/−/g,'-');
 // A stray comma is not a thousands separator: OCR '18,' must not become 18.
 if(raw.includes(',')&&!/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw))return null;
 const s=raw.replace(/,/g,'').replace(/\s*[×x]\s*10\s*\^?\s*([+-]?\d+)$/i,'e$1');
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
 const groups:Tick[][]=[];
 for(const tick of sorted){const last=groups.at(-1);if(last&&Math.abs(tick.p-last[0].p)<=span*.006){if(!last.some(t=>t.v===tick.v))last.push(tick);}else groups.push([tick]);}
 const unique=groups.slice(0,80).flatMap(g=>g.slice(0,4));
 const supportedBy=(scale:Scale,a:Tick,b:Tick)=>{const f=(v:number)=>scale==='log'?Math.log(v):v;const dv=f(b.v)-f(a.v);return groups.flatMap(group=>{const choices=group.filter(t=>scale==='linear'||t.v>0).map(t=>({t,error:Math.abs(a.p+(f(t.v)-f(a.v))*(b.p-a.p)/dv-t.p)/span})).sort((x,y)=>x.error-y.error);return choices.length&&choices[0].error<.022?[choices[0]]:[];});};
 let best:{scale:Scale;a:Tick;b:Tick;count:number;residual:number}|null=null;
 for(const scale of ['linear','log'] as const){
  const data=unique.filter(t=>scale==='linear'||t.v>0).slice(0,80);
  const f=(v:number)=>scale==='log'?Math.log(v):v;
  for(let i=0;i<data.length;i++)for(let j=i+1;j<data.length;j++){
   const a=data[i],b=data[j],dv=f(b.v)-f(a.v);
   if(Math.abs(b.p-a.p)<span*.12||dv===0)continue;
   const inliers=supportedBy(scale,a,b),count=inliers.length;
   const residual=inliers.reduce((s,e)=>s+e.error,0)/count;
   if(!best||count>best.count||(count===best.count&&residual+1e-5<best.residual))best={scale,a,b,count,residual};
  }
 }
 if(!best||best.count<2)return null;
 // Refit the consensus rather than anchoring to a possibly noisy pair.
 // Work in transformed value space, so the same calculation handles log axes.
 const f=(v:number)=>best!.scale==='log'?Math.log(v):v;
 const supported=supportedBy(best.scale,best.a,best.b).map(v=>v.t);
 if(supported.length>2){
  const meanV=supported.reduce((s,t)=>s+f(t.v),0)/supported.length;
  const meanP=supported.reduce((s,t)=>s+t.p,0)/supported.length;
  const variance=supported.reduce((s,t)=>s+(f(t.v)-meanV)**2,0);
  const fittedSlope=supported.reduce((s,t)=>s+(f(t.v)-meanV)*(t.p-meanP),0)/variance;
  const fit=(v:number)=>meanP+(f(v)-meanV)*fittedSlope;
  const residual=supported.map(t=>Math.abs(fit(t.v)-t.p)/span);
  if(Number.isFinite(fittedSlope)&&fittedSlope!==0&&residual.every(e=>e<.022)){
   const first=supported[0],last=supported[supported.length-1];
   best={...best,a:{...first,p:fit(first.v)},b:{...last,p:fit(last.v)},residual:residual.reduce((s,e)=>s+e,0)/residual.length};
  }
 }
 const anchor=(t:Tick)=>({point:axis==='x'?{x:t.p,y:plot.bottom}:{x:plot.left,y:t.p},value:String(t.v)});
 return {axis:{label:axis.toUpperCase(),scale:best.scale,anchors:[anchor(best.a),anchor(best.b)]},count:best.count,residual:best.residual,ambiguous:best.count===2};
}
/** Scope scale words to the axis margin, not titles or plotted data. */
export function axisMultiplier(labels:Label[],plot:Plot,axis:'x'|'y'):number|undefined{
 const choices=new Set<number>();
 for(const label of labels){
  const {x,y}=label;
  const inMargin=axis==='x'?x>plot.left+.03&&x<plot.right+.03&&y>plot.bottom&&y-plot.bottom<.2:y>=plot.top&&y<=plot.bottom&&x<plot.left&&plot.left-x<.23;
  if(!inMargin)continue;
  const s=label.text.trim().toLowerCase().replace(/³/g,'^3').replace(/⁶/g,'^6').replace(/⁹/g,'^9');
  const powers=/^(?:[×x]\s*)?10\s*\^\s*([+-]?\d+)$/.exec(s);
  const n=powers?10**Number(powers[1]):/^thousands?$/.test(s)?1000:/^millions?$/.test(s)?1e6:/^billions?$/.test(s)?1e9:undefined;
  if(n!==undefined&&Number.isFinite(n)&&n>0)choices.add(n);
 }
 return choices.size===1?[...choices][0]:undefined;
}
export function calibrateLabels(labels:Label[],plot:Plot){
 const x:Tick[]=[],y:Tick[]=[];
 for(const l of labels){const v=parseTick(l.text);if(v===null)continue;
  if(l.x>=plot.left-.025&&l.x<=plot.right+.025&&l.y>plot.bottom&&l.y-plot.bottom<.13)x.push({p:l.x,v});
  if(l.y>=plot.top-.025&&l.y<=plot.bottom+.025&&l.x<plot.left&&plot.left-l.x<.17)y.push({p:l.y,v});
 }
 const fits={x:fitAxis(x,'x',plot),y:fitAxis(y,'y',plot)};
 for(const key of ['x','y'] as const){const fit=fits[key],multiplier=axisMultiplier(labels,plot,key);if(fit&&multiplier!==undefined)fit.axis.multiplier=multiplier;}
 return fits;
}
