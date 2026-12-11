/** Preserve original source coordinate mapping while bounding optional
 * whole-page analysis. Region recognition retains its existing pixel limit. */
export function boundedRuleAnalysisSize(width:number,height:number,maxPixels:number,wholePage:boolean){
 if(![width,height,maxPixels].every(Number.isSafeInteger)||width<2||height<2||maxPixels<4)return;
 if(width<=maxPixels/height)return {width,height,resampled:false};
 if(!wholePage)return;
 const scale=Math.sqrt(maxPixels/width/height);
 const w=Math.floor(width*scale),h=Math.floor(height*scale);
 if(w<2||h<2||w>maxPixels/h)return;
 return {width:w,height:h,resampled:true};
}
