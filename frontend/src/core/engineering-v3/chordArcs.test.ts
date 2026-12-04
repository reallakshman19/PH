import {describe,it,expect} from 'vitest';
import {consolidateChordArcs} from './chordArcs';
import type {CurvePiece,RegionProfile} from './contracts';
const profile:RegionProfile={view:'isometric',representation:'thick-line',source:'native',scale:'nts',tolerancePt:.35,minPairWidthPt:1,maxPairWidthPt:50,thickStrokePt:2};
function chain(points:{x:number;y:number}[]):CurvePiece[]{return points.slice(1).map((b,i)=>({id:'p/'+i,pathId:'p',curve:{kind:'line',line:{a:points[i],b}},strokeWidth:2.16,style:'pipe',paint:'stroke',closed:false,clipped:false,dashed:false}));}
describe('sampled native arcs',()=>{
 it('retains endpoints and source lineage on a rounded segmented projection',()=>{
  const points=Array.from({length:19},(_,i)=>({x:100+5*Math.cos(i*Math.PI/27),y:100+5*Math.sin(i*Math.PI/27)}));
  const input=chain(points),out=consolidateChordArcs(input,profile);
  expect(out).toHaveLength(1);expect(out[0].curve.kind).toBe('ellipse');expect(out[0].memberIds).toEqual(input.map(p=>p.id));
 });
 it('does not turn a sharp corner or a straight line into a fitted elbow',()=>{
  for(const points of [[{x:0,y:0},{x:1,y:0},{x:2,y:0},{x:2,y:1},{x:2,y:2}],[{x:0,y:0},{x:1,y:0},{x:2,y:0},{x:3,y:0},{x:4,y:0}]]){
   const input=chain(points);expect(consolidateChordArcs(input,profile)).toEqual(input);
  }
 });
});
