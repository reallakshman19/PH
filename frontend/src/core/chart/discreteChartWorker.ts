import { detectDiscrete,type DiscreteMark } from './discreteChart';
import { detectColors,detectPlot,type Pixels,type Plot,type RGB } from './rasterChart';
type Job={pixels:Pixels;kind:'scatter'|'bar'|'stacked';plot?:Plot;color?:RGB;baseline?:number};
self.onmessage=(event:MessageEvent<Job>)=>{
 try{
 const {pixels,kind,plot,color,baseline}=event.data;
 const area=plot??detectPlot(pixels)??{left:0,right:1,top:0,bottom:1};
 const colors=color?[color]:detectColors(pixels,area);
 const groups:{color:RGB;marks:DiscreteMark[]}[]=colors.map(c=>({color:c,marks:detectDiscrete(pixels,area,c,kind,baseline??area.bottom)})).filter(g=>g.marks.length);
 self.postMessage({groups,plot:area});
 }catch(error){self.postMessage({error:error instanceof Error?error.message:String(error)});}
};
