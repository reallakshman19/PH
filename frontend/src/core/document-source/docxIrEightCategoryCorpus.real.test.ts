import {describe,it,expect} from 'vitest';
import {PDFDocument,StandardFonts,type PDFPage,type PDFFont} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import {mkdir,writeFile} from 'node:fs/promises';
import {readNativePageStructure} from './nativePageStructure';
import {importOcrTable} from '../ocr/ocrTableImport';
import {exportOcrDocumentDocx} from '../ocr/export/exportOcrDocumentDocx';
import {formatTableCsv,tableRowsForCsv} from '../writer-v2/table-pro/tableCsv';
import type {OcrPageResult,OcrTableBlock} from '../ocr/types';

const categories=['ruled','partially-ruled','borderless','borderless-sparse','sparse','merged','multiline','multipage','hierarchical'] as const;
type Category=typeof categories[number];
const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const direct=(parent:Element,name:string)=>Array.from(parent.children).filter(el=>el.namespaceURI===ns&&el.localName===name);
const content=(e:Element)=>Array.from(e.getElementsByTagNameNS(ns,'t')).map(n=>n.textContent??'').join('');
const normalized=(v:string)=>v.replace(/\n/g,'');
function paint(page:PDFPage,font:PDFFont,category:Category,variant:number,fragment:number){
 const left=40,top=550,w=110+variant*10,h=category==='borderless-sparse'?20+variant*2:40+variant*5;
 const borderless=category==='borderless'||category==='borderless-sparse';
 const rows=[['TAG','PRESSURE','TEMP'],['P'+variant+fragment+'1','001.50','200'],['P'+variant+fragment+'2','-12.5','125']];
 if(category==='sparse')rows[2][1]='';
 if(category==='borderless-sparse')rows.splice(2,0,['SPARE-'+variant,'','']);
 if(category==='merged')rows.unshift(['DESIGN VALUES','','']);
 if(category==='hierarchical')rows.unshift(['TAG','DESIGN','']);
 if(category==='hierarchical')rows[1][0]='';
 if(category==='multiline')rows[2][0]+='\nSPARE';
 const bottom=top-rows.length*h;
 const v=(x:number,y0:number,y1:number)=>page.drawLine({start:{x,y:y0},end:{x,y:y1},thickness:.6});
 const horizontal=(y:number,x0=left,x1=left+3*w)=>page.drawLine({start:{x:x0,y},end:{x:x1,y},thickness:.6});
 if(borderless||category==='multipage')page.drawText('Table 17'+(fragment?' (continued)':': Load data'),{x:left,y:top+24,size:12,font});
 if(!borderless){
  v(left,bottom,top);v(left+3*w,bottom,top);
  for(let c=1;c<3;c++){
   const x=left+c*w;
   const end=(category==='merged'||category==='hierarchical'&&c===2)?top-h:top;
   if(category==='partially-ruled'&&c===1){const mid=(bottom+end)/2;v(x,bottom,mid-.5);v(x,mid+.5,end);}else v(x,bottom,end);
  }
  for(let r=0;r<=rows.length;r++)horizontal(top-r*h,category==='hierarchical'&&r===1?left+w:left);
 }
 for(const [r,row] of rows.entries())for(const [c,value] of row.entries()){
  if(!value)continue;
  const x=left+c*w+7,y=top-r*h-(borderless?15:h*.55);
  const lines=value.split('\n');lines.forEach((text,i)=>page.drawText(text,{x,y:y-i*13,size:11,font}));
 }
 if(category!=='multipage')page.drawText('OUTSIDE CONTROL',{x:left,y:80,size:11,font});
 return rows;
}
describe('IR-01 independent eight-category actual source corpus',()=>{
 for(const category of categories)for(const variant of [0,1,2])it(category+' variant '+variant,async()=>{
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
  const expected=Array.from({length:category==='multipage'?2:1},(_,i)=>paint(pdf.addPage([600,700]),font,category,variant,i));
  const bytes=await pdf.save(),proxy=await getDocument({data:bytes.slice(),useSystemFonts:true}).promise;
  const folder='test-results/docx-mega/ir-eight-'+category+'-'+variant;
  await mkdir(folder,{recursive:true});
  await Promise.all([writeFile(folder+'/source.pdf',bytes),writeFile(folder+'/expected.json',JSON.stringify(expected))]);
  try{
   const pages:OcrPageResult[]=[];
   for(let i=0;i<expected.length;i++){
    const page=(await readNativePageStructure(await proxy.getPage(i+1),proxy,new AbortController().signal))!;
    pages.push(page);
   }
   const before=JSON.stringify(pages);
   const doc={documentFingerprint:'ir-eight-'+category+'-'+variant,createdAt:'2026-12-10',engineId:'tesseract-js',profileId:'default',diagnostics:[],pages};
   const out=await exportOcrDocumentDocx(doc);
   await writeFile(folder+'/editable.docx',out.bytes);
   const actual=pages.map(page=>page.blocks.filter(b=>b.type==='table').map(b=>importOcrTable(b as OcrTableBlock,{viewportTransform:page.viewportTransform}).data));
   await writeFile(folder+'/actual.json',JSON.stringify(actual.map(t=>t.map(data=>tableRowsForCsv(data)))));
   for(const [i,tables] of actual.entries()){
    if(tables.length===1)await writeFile(folder+'/table-'+(i+1)+'.csv',formatTableCsv(tableRowsForCsv(tables[0])));
    expect(tables).toHaveLength(1);
    expect(tableRowsForCsv(tables[0])).toEqual(expected[i]);
    if(category==='merged')expect(tables[0].rows[0].cells[0].colSpan).toBe(3);
    if(category==='hierarchical'){
     expect(tables[0].rows[0].cells[0].rowSpan).toBe(2);
     expect(tables[0].rows[0].cells[1].colSpan).toBe(2);
    }
   }
   const xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
   const body=new DOMParser().parseFromString(xml,'application/xml').getElementsByTagNameNS(ns,'body')[0];
   const emitted=direct(body,'tbl');
   expect(emitted).toHaveLength(expected.length);
   // Expand horizontal spans to the authored logical cell matrix. Word's
   // vertical continuation cells are explicit and must remain blank.
   const actualWord=emitted.map(t=>direct(t,'tr').map(row=>direct(row,'tc').flatMap(cell=>{
    const span=Number(cell.getElementsByTagNameNS(ns,'gridSpan')[0]?.getAttributeNS(ns,'val')??1);
    return [content(cell),...Array.from({length:Math.max(0,span-1)},()=> '')];
   })));
   expect(actualWord).toEqual(expected.map(t=>t.map(r=>r.map(normalized))));
   const fixed=await exportOcrDocumentDocx(doc,undefined,{preserveSourcePageGeometry:true});
   await writeFile(folder+'/source-layout.docx',fixed.bytes);
   const fixedXml=await(await JSZip.loadAsync(fixed.bytes)).file('word/document.xml')!.async('string');
   const fixedBody=new DOMParser().parseFromString(fixedXml,'application/xml').getElementsByTagNameNS(ns,'body')[0];
   expect(direct(fixedBody,'tbl').map(t=>direct(t,'tr').map(row=>direct(row,'tc').flatMap(cell=>[content(cell),...Array.from({length:Math.max(0,Number(cell.getElementsByTagNameNS(ns,'gridSpan')[0]?.getAttributeNS(ns,'val')??1)-1)},()=> '')])))).toEqual(actualWord);
   expect(fixedXml).toMatch(/w:w="12000"[^>]*w:h="14000"|w:h="14000"[^>]*w:w="12000"/);
   if(category==='borderless'||category==='borderless-sparse'){
    const table=pages[0].blocks.find(b=>b.type==='table') as OcrTableBlock;
    expect(table.id.startsWith('native-borderless-')).toBe(true);
    expect(table.rows.flatMap(r=>r.cells).filter(c=>c.text.trim()).every(c=>c.sourceStyle?.fontSize!==undefined)).toBe(true);
    expect(actual[0][0].defaultCellStyle?.borders?.top?.style).toBe('none');
    expect(fixedBody.getElementsByTagNameNS(ns,'tcBorders').length).toBeGreaterThan(0);
   }
   if(category==='hierarchical')expect(xml).toContain('w:vMerge');
   if(category==='multiline')expect(xml).toContain('w:br');
   if(category==='multipage'){
    const continuous=await exportOcrDocumentDocx(doc,undefined,{reflowContinuedTables:true});
    await writeFile(folder+'/continuous.docx',continuous.bytes);
    expect(continuous.joinedSourceContinuations).toBe(1);
    const outside=await exportOcrDocumentDocx(doc,undefined,{reflowContinuedTables:true,continuationCaptionsOutsideTable:true});
    await writeFile(folder+'/continuous-outside-caption.docx',outside.bytes);
    expect(outside.joinedSourceContinuations).toBe(1);
   }
   expect(JSON.stringify(pages)).toBe(before);
  }finally{await proxy.destroy();}
 },30000);
});
