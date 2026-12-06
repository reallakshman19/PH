import {describe,it,expect} from 'vitest';
import {planAnnotationGroupTransform,planAnnotationGroupLayout} from './geometryTransform';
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
    const unsupported=a('stamp','stamp',10,20,{nativeStampAppearanceKind:'imported',nativeStampRotationReadOnly:true});
    const result=planAnnotationGroupTransform([rect,other,unsupported],{kind:'rotate-clockwise'});
    expect(result.map(item=>item.id)).toEqual(['rect','other']);
    expect(result[0].data.rect).toEqual({x:15,y:15,width:10,height:20});
    expect(result[1].data.rect).toEqual({x:75,y:95,width:10,height:20});
  });
});

describe('page-local layout and text rotation',()=>{
  it('rotates text, stamp and every app callout branch about the same pivot',()=>{
    const text=a('text','textbox',10,20);
    const callout=a('callout','callout',50,20,{anchor:{x:45,y:30},leaders:[{id:'l',anchor:{x:45,y:30},knee:{x:48,y:32}}]});
    const stamp=a('stamp','stamp',90,20,{rotation:270});
    const patches=planAnnotationGroupTransform([text,callout,stamp],{kind:'rotate-clockwise'});
    expect(patches.map(p=>p.data.data?.rotation)).toEqual([90,90,0]);
    expect(patches[0].data.rect).toEqual({x:50,y:-20,width:20,height:10});
    const patch=patches[1].data;
    const anchor=patch.data!.leaders![0].anchor;
    // Renderer/writer turn the translated base around the moved body center.
    const cx=patch.rect!.x+patch.rect!.width/2,cy=patch.rect!.y+patch.rect!.height/2;
    expect({x:cx-(anchor.y-cy),y:cy+(anchor.x-cx)}).toEqual({x:55,y:10});
  });
  it('plans a 150000-object alignment without argument-spread limits or cross-page mixing',()=>{
    const items=Array.from({length:150000},(_,i)=>({...a(String(i),'shape-rect',i%75000,20),pageNumber:i<75000?1:2}));
    const updates=planAnnotationGroupLayout(items,{kind:'align',mode:'left'});
    expect(updates).toHaveLength(149998);
    expect(updates.every(p=>p.data.rect?.x===0)).toBe(true);
  });
});
