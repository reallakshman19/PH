import {describe,it,expect} from 'vitest';
import type {OcrPageResult} from '../ocr/types';
import {contentFromOcrPage} from './ocrCanvasBridge';
import {nativeContentPath,materializeNativePath,parseNativePathData,nativeControlPoints} from './nativePaths';
import {transformNativePath} from './pathTransforms';
import {parseCadEdits,type CadPathEdit} from '../cad-geometry/cadProjectCodec';

const rect=(x:number,y:number,width:number,height:number)=>({x,y,width,height});
const page:OcrPageResult={
  status:'success',pageNumber:1,pageIndex:0,geometryProvenance:'pdf-user-space-v2',
  blocks:[{id:'table1',type:'table',rect:rect(10,20,40,20),rows:[{id:'row1',cells:[
    {id:'cell1',text:'A',confidence:.9,bbox:rect(10,20,20,20)},
    {id:'cell2',text:'B',confidence:.9,bbox:rect(30,20,20,20)},
  ]}]}],
  lines:[{id:'table-line',pageIndex:0,text:'A B',confidence:1,bbox:rect(10,20,40,20),wordIds:[]},
    {id:'line2',pageIndex:0,text:'Corrected label',confidence:.8,bbox:rect(60,50,30,10),wordIds:[]}],
};
const region=rect(0,0,100,100);
describe('OCR to Canvas bridge',()=>{
  it('reuses source rectangles, corrected text and table cells without duplicating table text',()=>{
    const items=contentFromOcrPage(page,'doc-a',[1,0,0,-1,0,100],region);
    expect(items.map(c=>c.kind)).toEqual(['table','text']);
    expect(items[0].matrix).toEqual([1,0,0,1,10,60]);
    expect(items[1]).toMatchObject({kind:'text',text:'Corrected label',matrix:[1,0,0,1,60,40],source:{documentFingerprint:'doc-a',targetId:'line2'}});
    expect(contentFromOcrPage({...page,geometryProvenance:undefined},'doc-a',[1,0,0,-1,0,100],region)).toEqual([]);
    expect(contentFromOcrPage(page,'doc-a',[1,0,0,-1,0,100],rect(0,0,50,100))).toHaveLength(1);
  });
  it('maps rotated page coordinates using existing OCR viewport projection',()=>{
    const item=contentFromOcrPage(page,'doc-a',[0,1,1,0,0,0],region)[1];
    expect(item.matrix).toEqual([1,0,0,1,50,60]);
    expect(item.width).toBe(10);expect(item.height).toBe(30);
  });
  it('retains native content across edit serialization and transformations',()=>{
    const item=contentFromOcrPage(page,'doc-a',[1,0,0,-1,0,100],region)[1];
    const native=nativeContentPath(item),pathId='cad-local-path-1-'+'c'.repeat(32);
    const edit:CadPathEdit={pageNumber:1,pathId,pathSha256:'sha256:'+'a'.repeat(64),x:0,y:0,hidden:false,native,nativeOrder:0};
    const saved=parseCadEdits(JSON.parse(JSON.stringify([edit])),3,true)[0];
    expect(saved.native?.content).toEqual(item);
    const shape=transformNativePath(materializeNativePath(pathId,saved.native!),[0,2,-2,0,100,0]);
    expect(shape.content?.matrix).toEqual([0,2,-2,0,20,120]);
    expect(nativeControlPoints(saved.native!)).toEqual([]);
    expect(()=>parseNativePathData({...native,content:{...item,width:0}})).toThrow();
  });
});
