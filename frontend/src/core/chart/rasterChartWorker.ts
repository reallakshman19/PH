import { detectPlot, detectColors, traceColor, type Pixels, type Plot, type RGB } from './rasterChart';
type Job={pixels:Pixels;plot?:Plot;color?:RGB;axesOnly?:boolean};
self.onmessage=(event:MessageEvent<Job>)=>{
 try{
  const {pixels,plot,color,axesOnly}=event.data;
  const detected=plot??detectPlot(pixels);
  if(axesOnly){self.postMessage({plot:detected,curves:[]});return;}
  const area=detected??{left:0,right:1,top:0,bottom:1};
  const colors=color?[color]:detectColors(pixels,area);
  const curves=colors.flatMap(c=>{const v=traceColor(pixels,area,c);return v?[v]:[];});
  self.postMessage({plot:detected,curves});
 }catch(error){self.postMessage({error:error instanceof Error?error.message:String(error)});}
};
