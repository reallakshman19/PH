import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts, rgb, rectangle, fill, setFillingColor } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { OPS } from 'pdfjs-dist';
import { readNativeDocumentTables } from './nativeDocumentTables';
import { readNativePageStructure } from './nativePageStructure';
import { readNativePageOperators, nativePageImagePaint } from './nativePageOperators';
import { readNativeSourceScene } from './nativeSourceScene';
import { clearNativeEvidenceCache, getNativeEvidenceBudget, getNativeEvidenceDiagnostics, setNativeEvidenceBudget } from './nativeEvidenceCache';
import { nativeTableFromScene } from '../ocr/nativeTableFromGeometry';
import { importOcrTable } from '../ocr/ocrTableImport';
import { nativeRulingSegments } from '../ocr/tables/nativeRulingProjection';
import { convertTextContentToOcrPageResult } from '../ocr/ocrPdfSourceBridge';
import type { OcrAffineTransform } from '../ocr/types';

// A real 1x1 PNG image; embedded by pdf-lib into the mixed-page control.
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aG9sAAAAASUVORK5CYII=';
const tableRegion={x:19,y:39,width:162,height:82};
async function open(mixed=false) {
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([200,160]);
  const font=await pdf.embedFont(StandardFonts.Helvetica);
  // Explicit 0.4-point filled rules, no stroke, as in Word-generated PDFs.
  // Multiple disjoint contours in one PDF fill operation are common in
  // Word tables (the owner's p7 has 19 such paint operations).
  page.pushOperators(setFillingColor(rgb(0,0,0)),
    ...[20,100,180].map(x=>rectangle(x-.2,40,.4,80)),fill());
  page.pushOperators(setFillingColor(rgb(0,0,0)),
    ...[40,80,120].map(y=>rectangle(20,y-.2,160,.4)),fill());
  // Broad shaded background must not be reclassified as a ruling.
  page.drawRectangle({x:21,y:82,width:78,height:36,borderWidth:0,color:rgb(.9,.9,.9)});
  for(const [text,x,y] of [['A',32,95],['001',112,95],['B',32,55],['-1722',112,55]] as const)page.drawText(text,{x,y,font,size:10});
  if(mixed)page.drawImage(await pdf.embedPng(png),{x:4,y:4,width:10,height:10});
  return getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise;
}
describe('real PDF common native paint evidence',()=>{
  it('shares equivalent requests, isolates policies and one consumer abort',async()=>{
    const doc=await open();
    try{
      const page=await doc.getPage(1),abort=new AbortController();
      const cancelled=readNativePageOperators(page,'no-annotations',abort.signal);
      const active=readNativePageOperators(page,'no-annotations');
      const second=readNativePageOperators(page,'no-annotations');
      abort.abort();
      await expect(cancelled).rejects.toMatchObject({code:'OPERATION_CANCELLED'});
      const [a,b]=await Promise.all([active,second]);
      expect(a).toBe(b);
      const ordinary=await readNativePageOperators(page,'default');
      expect(ordinary).not.toBe(a);
      expect(nativePageImagePaint(a.fnArray).hasRasterImage).toBe(false);
    }finally{await doc.destroy();}
  });
  it('reuses one scene for CAD and native Table Pro without converting broad fills into rules',async()=>{
    const doc=await open();
    try{
      const page=await doc.getPage(1),signal=new AbortController().signal;
      const viewport=page.getViewport({scale:1}),transform=viewport.transform as unknown as OcrAffineTransform;
      const [a,b]=await Promise.all([readNativeSourceScene(page,tableRegion,undefined,signal),readNativeSourceScene(page,tableRegion,undefined,signal)]);
      expect(a.paths).toEqual(b.paths);
      expect(a.paths.every((path,i)=>path===b.paths[i])).toBe(true);
      const full=await readNativeSourceScene(page,undefined,undefined,signal);
      expect(a.paths.every(path=>full.paths.includes(path))).toBe(true);
      expect(a.paths.filter(path=>path.paintingOp==='fill'||path.paintingOp==='fill-even-odd')).toHaveLength(3);
      expect(a.paths.filter(path=>path.subpaths.length===3)).toHaveLength(2);
      expect(nativeRulingSegments(a.paths,a.region)).toHaveLength(6);
      const text=await page.getTextContent({disableNormalization:true});
      const native=convertTextContentToOcrPageResult({pageIndex:0,width:viewport.width,height:viewport.height,viewportTransform:transform,items:text.items.flatMap(i=>'str'in i?[i]:[])});
      const table=nativeTableFromScene({scene:a,transform,words:native.words??[],pageIndex:0});
      expect(table).toBeDefined();
      expect(importOcrTable(table!).data.rows.map(row=>row.cells.map(cell=>cell.text))).toEqual([['A','001'],['B','-1722']]);
      // Original CAD paths remain filled geometry rather than rewritten strokes.
      expect(a.paths.filter(path=>path.paintingOp==='fill'||path.paintingOp==='fill-even-odd')).toHaveLength(3);
    }finally{await doc.destroy();}
  });
  it('evicts optional retained text and scenes under a shared budget without stopping analysis',async()=>{
    const before=getNativeEvidenceBudget(),doc=await open();
    try{
      clearNativeEvidenceCache();
      setNativeEvidenceBudget({...before,maxEntries:1});
      const page=await doc.getPage(1),signal=new AbortController().signal;
      const a=await readNativeSourceScene(page,undefined,undefined,signal);
      expect(getNativeEvidenceDiagnostics().entries).toBe(1);
      const {readNativePageTextContent}=await import('./nativePageTextContent');
      await readNativePageTextContent(page,'normalized',()=>page.getTextContent(),signal,'real text');
      expect(getNativeEvidenceDiagnostics().entries).toBe(1);
      const b=await readNativeSourceScene(page,undefined,undefined,signal);
      expect(b).not.toBe(a);
      expect(b.paths).toEqual(a.paths);
      setNativeEvidenceBudget({...before,maxEntries:0});
      expect(getNativeEvidenceDiagnostics().entries).toBe(0);
      const c=await readNativeSourceScene(page,undefined,undefined,signal);
      expect(c.paths).toEqual(a.paths);
      expect(getNativeEvidenceDiagnostics().entries).toBe(0);
    }finally{setNativeEvidenceBudget(before);clearNativeEvidenceCache();await doc.destroy();}
  });
  it('does not interpret nested or intersecting fill contours as independent rules',async()=>{
    const pdf=await PDFDocument.create(),sheet=pdf.addPage([200,160]);
    sheet.pushOperators(setFillingColor(rgb(0,0,0)),rectangle(10,10,100,.5),
      rectangle(20,10,40,.5),fill());
    const doc=await getDocument({data:(await pdf.save()).slice(),useSystemFonts:true}).promise;
    try{
      const page=await doc.getPage(1);
      const scene=await readNativeSourceScene(page,undefined,undefined,new AbortController().signal);
      expect(scene.paths).toHaveLength(1);
      expect(scene.paths[0].subpaths).toHaveLength(2);
      expect(nativeRulingSegments(scene.paths,scene.region)).toHaveLength(0);
    }finally{await doc.destroy();}
  });
  it('retains a real native grid outside a known image placement, but not an overlapping or unverified grid',async()=>{
    const doc=await open(true);
    try{
      const page=await doc.getPage(1),signal=new AbortController().signal,whole={x:0,y:0,width:200,height:160};
      const logo={x:4,y:4,width:10,height:10};
      expect(await readNativeDocumentTables(page,whole,signal,doc)).toEqual([]);
      const tables=await readNativeDocumentTables(page,whole,signal,doc,[logo]);
      expect(tables).toHaveLength(1);
      expect(importOcrTable(tables[0]).data.rows.map(row=>row.cells.map(cell=>cell.text))).toEqual([['A','001'],['B','-1722']]);
      const structure=await readNativePageStructure(page,doc,signal,[logo]);
      expect(structure?.pageType).toBe('mixed');
      expect(structure?.blocks.filter(block=>block.type==='table')).toHaveLength(1);
      expect(await readNativeDocumentTables(page,whole,signal,doc,[{x:60,y:60,width:10,height:10}])).toEqual([]);
      expect(await readNativeDocumentTables(page,whole,signal,doc,[logo,logo])).toEqual([]);
      expect(await readNativeDocumentTables(page,whole,signal,doc)).toEqual([]);
    }finally{await doc.destroy();}
  });
  it('distinguishes image paint evidence from vector-only content and keeps mixed masking conservative',async()=>{
    const doc=await open(true);
    try{
      const page=await doc.getPage(1),signal=new AbortController().signal;
      const ops=await readNativePageOperators(page,'no-annotations',signal);
      const paint=nativePageImagePaint(ops.fnArray);
      expect(paint.hasRasterImage).toBe(true);
      expect(paint.paintOperationCount).toBeGreaterThan(0);
      const scene=await readNativeSourceScene(page,undefined,undefined,signal);
      expect(scene.imageOps).toBe(paint.paintOperationCount);
      const grouped=nativePageImagePaint([OPS.paintImageXObjectRepeat,OPS.beginGroup]);
      expect(grouped.oneBoxPerPaintPossible).toBe(false);
    }finally{await doc.destroy();}
  });
});
