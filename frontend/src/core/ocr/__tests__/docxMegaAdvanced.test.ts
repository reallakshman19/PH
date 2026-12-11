import {describe,it,expect} from 'vitest';
import JSZip from 'jszip';
import {exportOcrDocumentDocx} from '../export/exportOcrDocumentDocx';
import {findContinuedTableHeaders} from '../ocrContinuedTableHeaders';
import {associateDocxFigureCaptions} from '../export/ocrDocxFigureCaptions';
import type {OcrDocumentResult,OcrPageResult,OcrAnyBlock,OcrTableBlock,OcrAffineTransform} from '../types';
const rect={x:20,y:30,width:160,height:20};
const doc=(pages:OcrPageResult[]):OcrDocumentResult=>({documentFingerprint:'advanced-source',createdAt:'2026-12-10',engineId:'tesseract-js',profileId:'default',diagnostics:[],pages});
const page=(pageIndex:number,blocks:OcrAnyBlock[]):OcrPageResult=>({pageIndex,pageNumber:pageIndex+1,status:'success',structureReadingOrder:true,blocks});
const xml=async(source:OcrDocumentResult)=>(await JSZip.loadAsync((await exportOcrDocumentDocx(source)).bytes)).file('word/document.xml')!.async('string');
const table=(id:string,value:string,heading='VALUE'):OcrTableBlock=>({id,type:'table',rect:{x:20,y:30,width:160,height:60},rows:[['TAG',heading],[id,value]].map((row,r)=>({id:id+'-r'+r,cells:row.map((text,c)=>({id:id+'-'+r+'-'+c,text,confidence:1,bbox:{x:20+c*80,y:60-r*30,width:80,height:30}}))}))});
const caption=(text:string):OcrAnyBlock=>({id:'caption',type:'caption',rect,text});
describe('explicit continuation semantics, advanced content and source ownership',()=>{
 it('marks native repeat headers on explicitly continued fragments, preserves source rows and physical breaks',async()=>{
  const source=doc([page(0,[caption('Table 7: Load values'),table('A','001')]),page(1,[caption('Table 7 (continued)'),table('B','-2.50')])]);
  const before=JSON.stringify(source),body=await xml(source);
  expect(body.match(/<w:tblHeader(?:\s|\/|>)/g)).toHaveLength(2);
  expect(body.match(/<w:tbl(?:\s|>)/g)).toHaveLength(2);
  for(const text of ['Table 7: Load values','Table 7 (continued)','001','-2.50'])expect(body.split(text)).toHaveLength(2);
  expect(body.match(/<w:br\s+w:type="page"\s*\/>|<w:pageBreakBefore\s*\/>/g)).toHaveLength(1);expect(JSON.stringify(source)).toBe(before);
 });
 it('opt-in reflow joins explicit three-page chain without losing physical headers, captions, values or source',async()=>{
  const source=doc([page(0,[caption('Table 7: Load values'),table('A','001')]),page(1,[caption('Table 7 (continued)'),table('B','-2.50')]),page(2,[caption('Table 7 (continued)'),table('C','003')])]);
  const before=JSON.stringify(source),out=await exportOcrDocumentDocx(source,undefined,{reflowContinuedTables:true}),body=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
  expect(out.joinedSourceContinuations).toBe(2);expect(body.match(/<w:tbl(?:\s|>)/g)).toHaveLength(1);
  expect(body.match(/<w:tblHeader(?:\s|\/|>)/g)).toHaveLength(1);expect(body.match(/Table 7 \(continued\)/g)).toHaveLength(2);
  for(const value of ['001','-2.50','003'])expect(body.split(value)).toHaveLength(2);
  expect(body.match(/>TAG</g)).toHaveLength(3);expect(body.match(/<w:gridSpan[^>]*w:val="2"/g)).toHaveLength(2);
  expect(body.match(/<w:br\s+w:type="page"\s*\/>|<w:pageBreakBefore\s*\/>/g)??[]).toHaveLength(0);expect(JSON.stringify(source)).toBe(before);
 });
 it('keeps continuation captions outside the grid when explicitly selected, preserving all physical data rows',async()=>{
  const source=doc([page(0,[caption('Table 7: Load values'),table('A','001')]),page(1,[caption('Table 7 (continued)'),table('B','-2.50')]),page(2,[caption('Table 7 (continued)'),table('C','003')])]);
  const out=await exportOcrDocumentDocx(source,undefined,{reflowContinuedTables:true,continuationCaptionsOutsideTable:true});
  const body=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
  expect(out.joinedSourceContinuations).toBe(2);expect(body.match(/<w:tbl(?:\s|>)/g)).toHaveLength(1);expect(body.match(/<w:tr(?:\s|>)/g)).toHaveLength(6);
  expect(body.slice(0,body.indexOf('<w:tbl>')).match(/Table 7 \(continued\)/g)).toHaveLength(2);expect(body.match(/>TAG</g)).toHaveLength(3);
  expect(out.warnings.join(' ')).toContain('original mid-table positions are not preserved');
 });
 it('retains distinct physical fragments if conflicting source page or source-size preservation is selected',async()=>{
  const source=doc([page(0,[caption('Table 7: Load values'),table('A','001')]),page(1,[caption('Table 7 (continued)'),table('B','002')])]);
  const fixed=await exportOcrDocumentDocx(source,undefined,{reflowContinuedTables:true,preserveSourcePageGeometry:true});expect(fixed.joinedSourceContinuations).toBe(0);
  const conflict={...source,pages:[...source.pages,page(1,[caption('Table 7 (continued)'),table('B','999')])]};
  const out=await exportOcrDocumentDocx(conflict,undefined,{reflowContinuedTables:true});expect(out.joinedSourceContinuations).toBe(0);
  const body=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');expect(body).toContain('999');expect(body).toContain('002');
 });
 for(const [name,label,h,index] of [['unrelated table','Table 8 (continued)','VALUE',1],['different header','Table 7 (continued)','UNIT',1],['no explicit continuation','Table 7: New data','VALUE',1],['non-adjacent sheet','Table 7 (continued)','VALUE',2]] as const){
  it('does not infer continuation from '+name,()=>{
   const source=doc([page(0,[caption('Table 7: Load values'),table('A','001')]),page(index,[caption(label),table('B','002',h)])]);
   expect(findContinuedTableHeaders(source).size).toBe(0);
  });
 }
 for(const [i,expression] of ['F = m × a','P = F / A','σ = M / Z','Q = A × v','T ≥ 0','Δ = α × L','A = π × r','p ≤ 10','x^2 + y^2','\\frac{a}{b}'].entries()){
  it('equation '+(i+1)+' preserves exact reading and only uses OMML for supported verified linear text',async()=>{
   const source=doc([page(0,[{id:'math',type:'equation',rect,latex:expression,latexVerified:true}])]);
   const body=await xml(source);const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main',math='http://schemas.openxmlformats.org/officeDocument/2006/math';
   const dom=new DOMParser().parseFromString(body,'application/xml');
   const text=[...Array.from(dom.getElementsByTagNameNS(ns,'t')),...Array.from(dom.getElementsByTagNameNS(math,'t'))].map(n=>n.textContent).join('');
   expect(text).toBe(expression);expect(dom.getElementsByTagNameNS(math,'oMath').length).toBe(i<8?1:0);
  });
 }
 for(const [text,rtl] of [['压力 12.50 MPa',false],['ضغط 12.50 MPa',true],['לחץ 12.50 MPa',true],['அழுத்தம் 12.50 MPa',false],['圧力 12.50 MPa',false],['Давление 12.50 MPa',false]] as const){
  it('retains Unicode reading '+text+' and source paragraph direction',async()=>{
   const body=await xml(doc([page(0,[{id:'prose',type:'paragraph',rect,text}])]));
   expect(body).toContain(text);expect(/<w:bidi(?:\s|\/|>)/.test(body)).toBe(rtl);
  });
 }
 const transforms:OcrAffineTransform[]=[[1,0,0,-1,0,600],[0,1,1,0,0,0],[-1,0,0,1,500,0],[0,-1,-1,0,600,500]];
 const figure={id:'figure',type:'figure' as const,rect:{x:20,y:100,width:200,height:80}};
 const label={id:'label',type:'caption' as const,text:'Figure 1. Source view',rect:{x:30,y:85,width:100,height:10}};
 // PDF-space geometry is transformed from the same display-space arrangement.
 const inv=(t:OcrAffineTransform,r:typeof rect)=>{
  const [a,b,c,d,e,f]=t,det=a*d-b*c;
  const pts=[[r.x,r.y],[r.x+r.width,r.y],[r.x,r.y+r.height],[r.x+r.width,r.y+r.height]].map(([x,y])=>[(d*(x-e)-c*(y-f))/det,(-b*(x-e)+a*(y-f))/det]);
  const xs=pts.map(p=>p[0]),ys=pts.map(p=>p[1]);return {x:Math.min(...xs),y:Math.min(...ys),width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys)};
 };
 for(const [i,t] of transforms.entries())for(const variant of ['adjacent','competing','far'] as const){
  it('figure association '+i+' '+variant,()=>{
   const p={...page(0,[]),geometryProvenance:'pdf-user-space-v2' as const,viewportTransform:t};
   const f={...figure,rect:inv(t,{x:20,y:100,width:200,height:80})};
   const c={...label,rect:inv(t,{x:30,y:variant==='far'?240:185,width:100,height:10})};
   const competing={...f,id:'competing',rect:inv(t,{x:25,y:100,width:190,height:80})};
   const blocks=variant==='competing'?[competing,f,c]:[f,c];
   expect(associateDocxFigureCaptions(p,blocks,new Set(['figure','competing'])).size).toBe(variant==='adjacent'?1:0);
  });
 }
});
