export interface ViewPoint { x:number; y:number }
export interface PdfPlacement { x:number; y:number; width?:number; height?:number }
export interface PlacementViewport {
  width:number; height:number;
  convertToPdfPoint(x:number,y:number):number[];
  convertToViewportPoint(x:number,y:number):number[];
}
/** Normalized preview coordinates are converted through the actual PDF viewport
 * (including crop, rotation and user unit), not assumed to equal PDF points. */
export function capturePlacement(viewport:PlacementViewport, pageHeight:number, start:ViewPoint,end:ViewPoint, pointOnly:boolean):PdfPlacement {
  const pdf=(p:ViewPoint)=>viewport.convertToPdfPoint(p.x*viewport.width,p.y*viewport.height);
  const [ax,ay]=pdf(start);
  if(pointOnly)return {x:ax,y:ay};
  const [bx,by]=pdf(end);
  return {x:Math.min(ax,bx),y:pageHeight-Math.max(ay,by),width:Math.abs(ax-bx),height:Math.abs(ay-by)};
}
export function placementPreview(viewport:PlacementViewport,pageHeight:number,placement:PdfPlacement,pointOnly:boolean) {
  const point=(x:number,y:number)=>{const [vx,vy]=viewport.convertToViewportPoint(x,y);return{x:vx/viewport.width,y:vy/viewport.height};};
  if(pointOnly)return {start:point(placement.x,placement.y),end:point(placement.x,placement.y)};
  return {start:point(placement.x,pageHeight-placement.y),end:point(placement.x+(placement.width??0),pageHeight-placement.y-(placement.height??0))};
}
