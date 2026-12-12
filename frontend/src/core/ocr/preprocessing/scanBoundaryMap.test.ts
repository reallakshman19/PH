import {describe,it,expect} from 'vitest';
import {cloneScanBoundaryMap,scanToSource,sourceToScan,sourceScanEnvelope,type ScanBoundaryMap} from './scanBoundaryMap';
import {restoreScanGeometry,cloneScanBoundaryCorrection} from './scanSourceGeometry';
import {currentRasterSymbols,captureRasterWordEvidence} from '../engines/rasterSymbolEvidence';
import type {OcrPageResult} from '../types';
const map:ScanBoundaryMap={kind:'boundary-strips-v1',
 horizontal:Array.from({length:9},(_,i)=>[i/8,.04+.02*i/8,.94+.01*i/8] as const),
 vertical:Array.from({length:9},(_,i)=>[i/8,.04+.08*(i/8)**3,.96-.01*(i/8)] as const),
 targetX:[.05,.945],targetY:[.05,.95]};
const correction={map,width:1000,height:1400,pixelToPdf:[.5,0,0,-.5,0,700] as const};
describe('reversible page boundary correction',()=>{
 it('CF1 entire-frame inverse roundtrip including outer margins',()=>{for(let i=0;i<=20;i++)for(let j=0;j<=20;j++){const [x,y]=scanToSource(map,i/20,j/20),[u,v]=sourceToScan(map,x,y);expect(Math.hypot(u-i/20,v-j/20)).toBeLessThan(1e-10);}});
 it('CF2 conservative bounds include internal strip extrema',()=>{const [a,b,c,d]=sourceScanEnvelope(map,.24,.21,.88,.69);for(let i=0;i<=10;i++)for(let j=0;j<=10;j++){const [x,y]=scanToSource(map,.24+.64*i/10,.21+.48*j/10);expect(x).toBeGreaterThanOrEqual(a-1e-10);expect(x).toBeLessThanOrEqual(c+1e-10);expect(y).toBeGreaterThanOrEqual(b-1e-10);expect(y).toBeLessThanOrEqual(d+1e-10);}});
 it('CF3 invalid or collapsed boundaries cannot become coordinate authority',()=>{expect(cloneScanBoundaryMap({...map,vertical:map.vertical.map(s=>[s[0],.8,.1])})).toBeUndefined();expect(cloneScanBoundaryCorrection({...correction,pixelToPdf:[0,0,0,0,0,0]})).toBeUndefined();});
 it('CF4 corrected source symbol and cell bounds preserve word and cell ownership',()=>{
 const box={x:300,y:430,width:20,height:10},word={id:'w',pageIndex:0,text:'A',normalizedText:'a',confidence:.9,bbox:box,rasterEvidence:captureRasterWordEvidence('A',[{text:'A',bbox:{x0:600,x1:640,y0:520,y1:540}}],correction.pixelToPdf)};
 const page:OcrPageResult={status:'success',pageNumber:1,pageIndex:0,width:500,height:700,words:[word],blocks:[{id:'t',type:'table',rect:box,wordIds:['w'],rows:[{id:'r',cells:[{id:'c',bbox:box,text:'A',wordIds:['w'],confidence:.9}]}]}]};
 const restored=restoreScanGeometry(page,correction);expect(restored.words?.[0].scanAnalysisBox).toEqual(box);expect(restored.words?.[0].bbox).not.toEqual(box);expect(currentRasterSymbols(restored.words![0])?.[0].pdfBox).toEqual(restored.words![0].bbox);expect(restored.blocks[0].rows?.[0].cells[0].bbox).toEqual(restored.words![0].bbox);expect(restored.blocks[0].wordIds).toEqual(['w']);
 });
 it('CF5 map applies once, no second deformation of restored source boxes',()=>{const p:OcrPageResult={status:'success',pageNumber:1,blocks:[]};const r=restoreScanGeometry(p,correction);expect(restoreScanGeometry(r,correction)).toBe(r);});
 it('GF1 original records and archive map remain immutable',()=>{const before=JSON.stringify(correction),c=cloneScanBoundaryCorrection(correction)!;c.map.vertical.pop();expect(JSON.stringify(correction)).toBe(before);});
 it('GF2 uncorrected recognition retains established object identity',()=>{const p:OcrPageResult={status:'success',pageNumber:1,blocks:[]};expect(restoreScanGeometry(p)).toBe(p);});
});
