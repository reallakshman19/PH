import { areaBoundary,pieShares } from './filledChart';
import { detectColors,detectPlot,type Pixels,type Plot } from './rasterChart';
import type { Point } from './manualChart';
type Job={pixels:Pixels;kind:'area'|'pie';plot?:Plot;baseline?:number;center?:Point;edge?:Point};
self.onmessage=(event:MessageEvent<Job>)=>{
 try{
 const {pixels,kind,plot,baseline,center,edge}=event.data;
 const area=plot??detectPlot(pixels)??{left:0,right:1,top:0,bottom:1};
 const colors=detectColors(pixels,kind==='pie'?{left:0,right:1,top:0,bottom:1}:area);
 if(kind==='pie'){if(!center||!edge)throw new Error('Pick pie center and edge.');self.postMessage(pieShares(pixels,center,edge,colors));}
 else self.postMessage({curves:colors.flatMap(c=>{const curve=areaBoundary(pixels,area,c,baseline);return curve?[curve]:[];})});
 }catch(error){self.postMessage({error:error instanceof Error?error.message:String(error)});}
};
