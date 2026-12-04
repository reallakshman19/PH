import { describe,it,expect } from 'vitest';
import { newChartHistory,commitChart,undoChart,redoChart } from './chartHistory';
import { appendPastedRows,bulkRows,nearestCurve } from './chartEditing';
import { chartCsv,newChartDraft,sampleValues } from './manualChart';
import { detectDiscrete } from './discreteChart';
import type { Pixels } from './rasterChart';
const image=():Pixels=>({width:100,height:100,data:new Uint8ClampedArray(40000).fill(255)});
const rect=(p:Pixels,x:number,y:number,w:number,h:number)=>{for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++)p.data.set([20,80,200,255],(j*p.width+i)*4);};
const plot={left:.1,right:.9,top:.1,bottom:.9};
describe('chart editing',()=>{
 it('undoes and redoes bulk paste without fabricating plotted locations',()=>{const h=commitChart(newChartHistory(),d=>appendPastedRows(d,'1\t2\n3\t4','A','left'));expect(h.present.samples).toHaveLength(2);expect(h.present.samples[0].located).toBe(false);expect(sampleValues(h.present,h.present.samples[0])).toEqual({x:1,y:2});expect(undoChart(h).present.samples).toHaveLength(0);expect(redoChart(undoChart(h)).present.samples).toHaveLength(2);});
 it('retains blank first and last spreadsheet cells',()=>{const d=appendPastedRows(newChartDraft(),'\t20\n30\t','A','left');expect(d.samples.map(s=>sampleValues(d,s))).toEqual([{x:null,y:20},{x:30,y:null}]);});
 it('bulk removes selected rows and clears redo after edits',()=>{const h=commitChart(newChartHistory(),d=>appendPastedRows(d,'1\t2\n3\t4','A','left'));expect(bulkRows(h.present,new Set([1]),'delete').samples.map(s=>s.id)).toEqual([2]);expect(commitChart(undoChart(h),d=>({...d,samples:[]})).future).toEqual([]);});
 it('selects nearest curve in display coordinates',()=>{expect(nearestCurve([{id:'a',color:'#000000',segments:[{kind:'line',a:{x:0,y:.2},b:{x:1,y:.2}}]},{id:'b',color:'#000000',segments:[{kind:'line',a:{x:0,y:.7},b:{x:1,y:.7}}]}],{x:.5,y:.69},500,300)?.id).toBe('b');});
 it('keeps dual-axis values separate in CSV',()=>{const d=newChartDraft();d.yRight={label:'Pressure',scale:'linear',anchors:[null,null]};const a=appendPastedRows(d,'1\t20','A','left');const b=appendPastedRows(a,'1\t200','B','right');expect(chartCsv(b)).toContain('"Pressure"');expect(chartCsv(b)).toContain('"B",1,,200');});
 it('calibrates a right-axis sample independently',()=>{const d=newChartDraft();d.x.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:1,y:1},value:'100'}];d.yRight={label:'Right',scale:'linear',anchors:[{point:{x:1,y:1},value:'0'},{point:{x:1,y:0},value:'1000'}]};expect(sampleValues(d,{id:1,series:'R',point:{x:.5,y:.5},yAxis:'right'})).toEqual({x:50,y:500});});
});
describe('discrete chart extraction',()=>{
 it('recovers isolated scatter centers rather than connecting points',()=>{const p=image();rect(p,20,30,5,5);rect(p,70,60,5,5);const marks=detectDiscrete(p,plot,[20,80,200],'scatter');expect(marks).toHaveLength(2);expect(marks[0].point.x).toBeCloseTo(.225);});
 it('recovers bars above and below an explicit baseline',()=>{const p=image();rect(p,20,20,10,30);rect(p,60,50,10,25);const marks=detectDiscrete(p,plot,[20,80,200],'bar',.5);expect(marks).toHaveLength(2);expect(marks[0].point.y).toBeCloseTo(.2);expect(marks[1].point.y).toBeCloseTo(.75);});
 it('does not interpret an isolated rectangle as a baseline bar',()=>{const p=image();rect(p,20,20,10,10);expect(detectDiscrete(p,plot,[20,80,200],'bar')).toHaveLength(0);});
});
