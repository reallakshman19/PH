import {describe,it,expect} from 'vitest';
import {cloneScanBoundaryMap,scanToSource,sourceToScan,sourceScanEnvelope,type ScanBoundaryMap} from './scanBoundaryMap';
import {restoreScanGeometry,cloneScanBoundaryCorrection,createScanSourceGeometry} from './scanSourceGeometry';
import {projectScanAnalysisPage} from './scanAnalysisGeometry';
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

describe('shared corrected raster figure layout and physical custody',()=>{
 const crop={x:260,y:310,width:120,height:75},body={x:260,y:282,width:120,height:18};
 const fixture=():OcrPageResult=>{
  const page:OcrPageResult={status:'success',pageType:'scanned',geometryProvenance:'pdf-user-space-v2',viewportTransform:correction.pixelToPdf,pageIndex:0,pageNumber:1,width:500,height:700,blocks:[{id:'body',type:'caption',text:'Figure 1. Source reading',rect:body},{id:'source-image-0:0',type:'figure',source:'ocr-raster-figure',rect:crop}]};
  const restored=restoreScanGeometry(page,correction);
  return {...restored,sourceImageRegions:[createScanSourceGeometry(correction).rect(crop)],scanAnalysisImageRegions:[{...crop}]};
 };
 it('CF1 figure and caption use the same corrected plane',()=>{const p=fixture(),r=projectScanAnalysisPage(p);expect(r).not.toBe(p);expect(r.blocks[0].rect).toEqual(body);expect(r.blocks[1].rect).toEqual(crop);expect(r.sourceImageRegions).toEqual([crop]);});
 it('CF2 physical crop remains the original inverse mapped envelope',()=>{const p=fixture();expect(p.sourceImageRegions![0]).toEqual(p.blocks[1].rect);expect(p.sourceImageRegions![0]).not.toEqual(crop);});
 it('CF3 stale physical footprint never reuses the old layout geometry',()=>{const p=fixture();p.sourceImageRegions![0].x+=3;expect(projectScanAnalysisPage(p)).toBe(p);});
 it('CF4 mismatched region index cannot be projected',()=>{const p=fixture();p.scanAnalysisImageRegions=[];expect(projectScanAnalysisPage(p)).toBe(p);});
 it('CF5 changed physical caption geometry retains original coordinates',()=>{const p=fixture();p.blocks[0].rect.x+=2;expect(projectScanAnalysisPage(p)).toBe(p);});
 it('GF1 projection preserves all source records and does not alias crop bounds',()=>{const p=fixture(),before=JSON.stringify(p),r=projectScanAnalysisPage(p);r.sourceImageRegions![0].x++;expect(JSON.stringify(p)).toBe(before);});
 it('GF2 native and mixed pages remain unchanged',()=>{for(const kind of ['bornDigital','mixed'] as const){const p={...fixture(),pageType:kind};expect(projectScanAnalysisPage(p)).toBe(p);}});
});
