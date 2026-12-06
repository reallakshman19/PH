import {describe,it,expect} from 'vitest';
import {pdfPointToPageView,pageViewPointToPdf} from './pageSpace';
import {invertAffineMatrix,transformPoint,affineAroundPoint,transformRectBounds} from './matrix';
import {createMarkupSpace,pdfPointToView,viewPointToPdf} from '../pdf-annotations/markupGeometry';
import {pdfToViewportPoint,viewportToPdfPoint} from '../writer-v2/coordinateTransform';

describe('shared coordinate kernel',()=>{
  it.each([0,90,180,270] as const)('round-trips rotated crop spaces (%i)',rotation=>{
    const crop={x:-30,y:18,width:300,height:500}, p={x:44,y:92};
    const markup=createMarkupSpace(crop,rotation);
    const space={...markup,scale:2.5};
    const q=pdfPointToPageView(p,space);
    expect(pageViewPointToPdf(q,space)).toEqual(p);
    const native=pdfPointToView(p.x,p.y,markup);
    expect(q).toEqual({x:native.x*2.5,y:native.y*2.5});
    expect(viewPointToPdf(native.x,native.y,markup)).toEqual(p);
    const viewport={pdfWidth:crop.width,pdfHeight:crop.height,rotation,scale:2.5};
    const local={x:p.x-crop.x,y:p.y-crop.y};
    expect(pdfToViewportPoint(local,viewport)).toEqual(q);
    expect(viewportToPdfPoint(q,viewport)).toEqual(local);
  });
  it('inverts well-conditioned tiny scales and rejects singular or non-finite inputs',()=>{
    const m:[number,number,number,number,number,number]=[0,1e-9,-1e-9,0,0,0];
    const inverse=invertAffineMatrix(m)!;
    expect(inverse).not.toBeNull();
    const p=transformPoint(transformPoint({x:2,y:3},m),inverse);
    expect(p.x).toBeCloseTo(2,12);expect(p.y).toBeCloseTo(3,12);
    expect(invertAffineMatrix([1,1,1,1,0,0])).toBeNull();
    expect(invertAffineMatrix([NaN,0,0,1,0,0])).toBeNull();
  });
  it('keeps a rotation pivot fixed and encloses all four corners',()=>{
    const pivot={x:4,y:5},m=affineAroundPoint([0,1,-1,0,0,0],pivot);
    expect(transformPoint(pivot,m)).toEqual(pivot);
    expect(transformRectBounds({x:4,y:5,width:2,height:3},m)).toEqual({x:1,y:5,width:3,height:2});
  });
});
