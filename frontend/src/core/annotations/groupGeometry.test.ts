import {describe,it,expect} from 'vitest';
import {planAnnotationGroupTransform} from './geometryTransform';
import type {PdfAnnotation} from './types';
const a=(id:string,type:PdfAnnotation['type'],x:number,y:number,data:PdfAnnotation['data']={}):PdfAnnotation=>({id,type,pageNumber:1,rect:{x,y,width:20,height:10},data,createdAt:1,updatedAt:1});
describe('group geometry',()=>{
  it('resizes mixed app geometry and all callout branches in the same coordinate basis',()=>{
    const line=a('line','line',10,20,{points:[0,0,20,10],coordinateSpace:'rect-local'});
    const callout=a('callout','callout',50,40,{leaders:[{id:'leader',anchor:{x:45,y:30},knee:{x:48,y:35}}]});
    const result=planAnnotationGroupTransform([line,callout],{kind:'resize',scaleX:2,scaleY:2});
    expect(result[0].data.rect).toEqual({x:10,y:20,width:40,height:20});
    expect(result[0].data.data?.points).toEqual([0,0,40,20]);
    expect(result[1].data.rect).toEqual({x:90,y:60,width:40,height:20});
    expect(result[1].data.data?.leaders?.[0].anchor).toEqual({x:80,y:40});
    expect(result[1].data.data?.leaders?.[0].knee).toEqual({x:86,y:50});
  });
  it('uses separate page pivots and preserves unsupported artwork',()=>{
    const rect=a('rect','shape-rect',10,20);
    const other={...a('other','shape-ellipse',70,100),pageNumber:2};
    const unsupported=a('stamp','stamp',10,20);
    const result=planAnnotationGroupTransform([rect,other,unsupported],{kind:'rotate-clockwise'});
    expect(result.map(item=>item.id)).toEqual(['rect','other']);
    expect(result[0].data.rect).toEqual({x:15,y:15,width:10,height:20});
    expect(result[1].data.rect).toEqual({x:75,y:95,width:10,height:20});
  });
});
