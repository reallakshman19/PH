import {describe,it,expect} from 'vitest';
import {distanceToBackground,fillMask,medialRoutes} from './medial';
import type {CadHarvestedPath,Point2D} from '../cad-geometry/types';
import {extractPieces} from './geometry';
import {profileForRegion,type AcquiredRegion} from './contracts';
const p=(x:number,y:number):Point2D=>({x,y});
function outline(points:Point2D[]):CadHarvestedPath['subpaths'][number]{
  return {points,isClosed:true,operations:[{type:'move',point:points[0]},...points.slice(1).map(point=>({type:'line' as const,point})),{type:'close'}]};
}
describe('V3 filled and raster geometry',()=>{
  it('computes distance to background without changing the mask',()=>{
    const mask=new Uint8Array(49);for(let y=1;y<6;y++)for(let x=1;x<6;x++)mask[y*7+x]=1;
    const copy=mask.slice(),d=distanceToBackground(mask,7,7);
    expect(d[24]).toBe(3);expect(d[0]).toBe(0);expect(mask).toEqual(copy);
  });
  it('preserves even-odd holes in a filled vector mask',()=>{
    const path:CadHarvestedPath={id:'ring',strokeWidth:0,paintingOp:'fill-even-odd',subpaths:[outline([p(0,0),p(20,0),p(20,20),p(0,20)]),outline([p(5,5),p(15,5),p(15,15),p(5,15)])]};
    const {mask,w}=fillMask(path,{x:0,y:0,width:20,height:20},1);
    expect(mask[4*w+4]).toBe(1);expect(mask[12*w+12]).toBe(0);
  });
  it('recovers derived centerline geometry from a filled nonrectangular outline',()=>{
    const path:CadHarvestedPath={id:'L',strokeWidth:0,paintingOp:'fill',subpaths:[outline([p(5,5),p(80,5),p(80,70),p(70,70),p(70,15),p(5,15)])]};
    const scene:AcquiredRegion={input:{documentId:'d',revision:'1',region:{id:'r',name:'r',pageNumber:1,view:'plan',scale:'nts',lines:'unknown',rect:{x:0,y:0,width:100,height:100}}},paths:[path],text:[],ocr:[],raster:[],notes:[]};
    const profile=profileForRegion(scene.input.region),routes=medialRoutes([path],extractPieces(scene,profile),profile,scene.input.region.rect,[]);
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.every(r=>r.kind==='filled-outline'&&r.graphicalWidthPt!==undefined)).toBe(true);
  });
});
