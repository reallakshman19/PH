import {describe,it,expect} from 'vitest';
import {applyFramePoint,mapRecognitionRect,pageRotationMatrix,recognitionFrameMatrix,rotateRecognitionTransform} from './recognitionFrameTransform';
describe('cross-region recognition frame transfer',()=>{
  it('preserves point correspondence across different page rotations',()=>{
    const rect={x:30,y:20,width:60,height:40},transform={offsetX:50,offsetY:70,scale:1.5,rotationDeg:12};
    const related={pageIndex:1,angle:90 as const,width:300,height:500},primary={pageIndex:0,angle:270 as const,width:600,height:400};
    const nextRect=mapRecognitionRect(rect,pageRotationMatrix(related));
    const next=rotateRecognitionTransform(rect,transform,related,primary);
    for(const p of [{x:30,y:20},{x:48,y:53},{x:90,y:60}]){
      const expected=applyFramePoint(pageRotationMatrix(primary),applyFramePoint(recognitionFrameMatrix(rect,transform),p));
      const actual=applyFramePoint(recognitionFrameMatrix(nextRect,next),applyFramePoint(pageRotationMatrix(related),p));
      expect(actual.x).toBeCloseTo(expected.x,8);expect(actual.y).toBeCloseTo(expected.y,8);
    }
  });
  it('preserves legacy offset and scale at zero rotation',()=>{
    const rect={x:10,y:20,width:30,height:40};
    expect(mapRecognitionRect(rect,recognitionFrameMatrix(rect,{offsetX:5,offsetY:7,scale:2}))).toEqual({x:15,y:27,width:60,height:80});
  });
});
