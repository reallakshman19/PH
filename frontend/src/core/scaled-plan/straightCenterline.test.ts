import { describe, expect, it } from 'vitest';
import type { SourceScenePath } from '@/core/cad-geometry/sourceScene';
import type { PlanSpan } from './planCalibration';
import { pickStraightOutline, proposeStraightCenterline, type SelectedOutline } from './straightCenterline';
const box={x:0,y:0,width:100,height:100};
const edge=(id:string,span:PlanSpan,layer='a'):SelectedOutline=>({span,pieceIds:[id],bandCount:1,layer});
const piece=(id:string,span:PlanSpan,dashArray?:number[]):SourceScenePath=>({
  id,paintingOp:'stroke',strokeWidth:1,dashArray,layerName:'a',
  bounds:{x:0,y:0,width:100,height:100},
  subpaths:[{points:[...span],isClosed:false,operations:[{type:'move',point:span[0]},{type:'line',point:span[1]}]}],
});
const vertical=(x:number,y1=10,y2=90):PlanSpan=>[{x,y:y1},{x,y:y2}];

describe('straight source outline review',()=>{
  it('proposes only the common in-plan span, with the midpoint and both evidence lines',()=>{
    const pair=proposeStraightCenterline(edge('a',vertical(20,-30,90)),edge('b',vertical(32,110,15)),box);
    expect(pair.span).toEqual([{x:26,y:15},{x:26,y:90}]);
    expect(pair.lengthPt).toBe(75);
    expect(pair.displayedGapPt).toBe(12);
  });
  it('preserves both source IDs for a thin outline band and ignores dashed strokes',()=>{
    const p=pickStraightOutline([piece('a',vertical(20)),piece('b',vertical(20.8)),piece('dash',vertical(20.4),[2,2])],{x:20.4,y:55},box,4);
    expect(p.bandCount).toBe(2);
    expect(p.span).toEqual(vertical(20.4));
    expect([...p.pieceIds].sort()).toEqual(['a/0/1','b/0/1']);
  });
  it('refuses a tie between distinct strokes',()=>{
    expect(()=>pickStraightOutline([piece('a',vertical(20)),piece('b',vertical(22))],{x:21,y:55},box,4)).toThrow('ambiguous');
  });
  it('rejects the same edge, layer conflict, crossing, and nonoverlap',()=>{
    const a=edge('a',vertical(20));
    expect(()=>proposeStraightCenterline(a,a,box)).toThrow('distinct');
    expect(()=>proposeStraightCenterline(a,edge('b',vertical(32,30,30)),box)).toThrow('long enough');
    expect(()=>proposeStraightCenterline(a,edge('b',vertical(32),'other'),box)).toThrow('different source layers');
    expect(()=>proposeStraightCenterline(a,edge('b',[{x:40,y:15},{x:10,y:75}]),box)).toThrow('not parallel');
    expect(()=>proposeStraightCenterline(edge('a',vertical(20,10,30)),edge('b',vertical(28,40,70)),box)).toThrow('overlap');
    expect(()=>proposeStraightCenterline(a,edge('b',[{x:32,y:10},{x:33.5,y:90}]),box)).toThrow('taper');
  });
});
