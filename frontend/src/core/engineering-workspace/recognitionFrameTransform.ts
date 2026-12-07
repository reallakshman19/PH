import type {AffineMatrix2D,Point2D} from '@/core/cad-geometry/types';
import type {RecognitionGroupRelation,SourceRegionRect} from './sourceRegions';
import type {WorkflowRotation} from '@/core/macro/workflowProjectRotation';
type Transform=NonNullable<RecognitionGroupRelation['transform']>;
export function applyFramePoint(m:AffineMatrix2D,p:Point2D):Point2D{
  return {x:m[0]*p.x+m[2]*p.y+m[4],y:m[1]*p.x+m[3]*p.y+m[5]};
}
function multiply(a:AffineMatrix2D,b:AffineMatrix2D):AffineMatrix2D{
  return [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];
}
function inverseRigid(m:AffineMatrix2D):AffineMatrix2D{return [m[0],m[2],m[1],m[3],-m[0]*m[4]-m[1]*m[5],-m[2]*m[4]-m[3]*m[5]];}
export function pageRotationMatrix(r?:WorkflowRotation):AffineMatrix2D{
  if(!r)return [1,0,0,1,0,0];
  if(r.angle===90)return [0,1,-1,0,r.height,0];
  if(r.angle===180)return [-1,0,0,-1,r.width,r.height];
  return [0,-1,1,0,0,r.width];
}
/** Existing offset and scale are relative to the related region's top-left.
 * The stored rotation angle uses the same clockwise display-space convention. */
export function recognitionFrameMatrix(rect:SourceRegionRect,transform:Transform):AffineMatrix2D{
  const scale=transform.scale??1,angle=(transform.rotationDeg??0)*Math.PI/180;
  const a=scale*Math.cos(angle),b=scale*Math.sin(angle),c=-b,d=a;
  return [a,b,c,d,rect.x+transform.offsetX-a*rect.x-c*rect.y,rect.y+transform.offsetY-b*rect.x-d*rect.y];
}
export function mapRecognitionRect(rect:SourceRegionRect,m:AffineMatrix2D):SourceRegionRect{
  const points=[applyFramePoint(m,rect),applyFramePoint(m,{x:rect.x+rect.width,y:rect.y}),applyFramePoint(m,{x:rect.x,y:rect.y+rect.height}),applyFramePoint(m,{x:rect.x+rect.width,y:rect.y+rect.height})];
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y);const x=Math.min(...xs),y=Math.min(...ys);
  return {x,y,width:Math.max(...xs)-x,height:Math.max(...ys)-y};
}
/** Re-express an existing registered similarity in both new page frames.
 * This changes sheet coordinates only, never engineering lengths or OD. */
export function rotateRecognitionTransform(rect:SourceRegionRect,transform:Transform,related?:WorkflowRotation,primary?:WorkflowRotation):Transform{
  const relatedFrame=pageRotationMatrix(related),primaryFrame=pageRotationMatrix(primary);
  const matrix=multiply(primaryFrame,multiply(recognitionFrameMatrix(rect,transform),inverseRigid(relatedFrame)));
  const anchor=mapRecognitionRect(rect,relatedFrame),mapped=applyFramePoint(matrix,anchor);
  return {...transform,scale:Math.hypot(matrix[0],matrix[1]),rotationDeg:Math.atan2(matrix[1],matrix[0])*180/Math.PI,offsetX:mapped.x-anchor.x,offsetY:mapped.y-anchor.y};
}
