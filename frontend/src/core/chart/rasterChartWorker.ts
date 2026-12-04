import { reconstructStraightLines } from './straightChart';
import { detectPlot, detectColors, traceColorTracks, type Pixels, type Plot, type RGB } from './rasterChart';
type Job={pixels:Pixels;plot?:Plot;color?:RGB;axesOnly?:boolean;bridgeGaps?:boolean;straight?:boolean};
self.onmessage=(event:MessageEvent<Job>)=>{
 try{
  const {pixels,plot,color,axesOnly,bridgeGaps,straight}=event.data;
  const detected=plot??detectPlot(pixels);
  if(axesOnly){self.postMessage({plot:detected,curves:[]});return;}
  const area=detected??{left:0,right:1,top:0,bottom:1};
  if(straight){self.postMessage({plot:detected,curves:reconstructStraightLines(pixels,area)});return;}
  const colors=color?[color]:detectColors(pixels,area);
  const curves=colors.flatMap(c=>traceColorTracks(pixels,area,c,75,{bridgeGaps}));
  self.postMessage({plot:detected,curves});
 }catch(error){self.postMessage({error:error instanceof Error?error.message:String(error)});}
};
