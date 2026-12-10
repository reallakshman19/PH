import { describe,expect,it } from 'vitest';
import { mkdir,writeFile } from 'node:fs/promises';
import { PDFDocument,StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import { readNativePageStructure } from './nativePageStructure';
import { importOcrTable } from '../ocr/ocrTableImport';
import { exportOcrDocumentDocx } from '../ocr/export/exportOcrDocumentDocx';
import { tableRowsForCsv,formatTableCsv } from '../writer-v2/table-pro/tableCsv';
import type { OcrPageResult,OcrTableBlock } from '../ocr/types';
const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const direct=(parent:Element,name:string)=>Array.from(parent.children).filter(el=>el.namespaceURI===ns&&el.localName===name);
const text=(element:Element)=>Array.from(element.getElementsByTagNameNS(ns,'t')).map(n=>n.textContent??'').join('');
function matrix(index:number){
 const cols=2+index%3,rows=3+index%2;
 return Array.from({length:rows},(_,r)=>Array.from({length:cols},(_,c)=>{
  if(r===0)return ['TAG','VALUE','UNIT','NOTE'][c];
  if(c===0)return 'P'+(index+1)+'-'+r;
  if(c===1)return index%2===0?'-'+(index*10+r)+'.50':String(index*10+r).padStart(4,'0');
  if(c===2)return (r+index)%3===0?'':'kPa';
  return r===1?'Check': '';
 }));
}
describe('generated native engineering PDF corpus: 12 documents, 24 source pages and table regions',()=>{
 for(let n=0;n<12;n++)it('document '+(n+1)+' preserves both independent authored tables and prose',async()=>{
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
  const expected=[matrix(n*2),matrix(n*2+1)];
  for(const [p,rows] of expected.entries()){
   const sheet=pdf.addPage([540,680]),cols=rows[0].length;
   const widths=Array.from({length:cols},(_,c)=>80+((n+p+c)%4)*20);
   const xs=[35];for(const width of widths)xs.push(xs.at(-1)!+width);
   const height=36+(n%3)*8,top=560,bottom=top-rows.length*height;
   for(const x of xs)sheet.drawLine({start:{x,y:bottom},end:{x,y:top},thickness:.5});
   for(let r=0;r<=rows.length;r++)sheet.drawLine({start:{x:xs[0],y:top-r*height},end:{x:xs.at(-1)!,y:top-r*height},thickness:.5});
   rows.forEach((row,r)=>row.forEach((value,c)=>{if(value)sheet.drawText(value,{x:xs[c]+7,y:top-r*height-height*.65,size:11,font});}));
   sheet.drawText('SOURCE CONTROL '+n+' PAGE '+p,{x:35,y:80,size:10,font});
  }
  const input=await pdf.save(),doc=await getDocument({data:input.slice(),useSystemFonts:true}).promise;
  try{
   const pages:OcrPageResult[]=[];
   for(let p=0;p<2;p++){
    const source=await readNativePageStructure(await doc.getPage(p+1),doc,new AbortController().signal);
    expect(source).toBeDefined();pages.push(source!);
    const tables=source!.blocks.filter(b=>b.type==='table') as OcrTableBlock[];
    expect(tables).toHaveLength(1);
    const data=importOcrTable(tables[0],{viewportTransform:source!.viewportTransform}).data;
    expect(tableRowsForCsv(data)).toEqual(expected[p]);
    expect(formatTableCsv(tableRowsForCsv(data))).toBe(expected[p].map(row=>row.map(v=>'"'+v+'"').join(',')).join('\r\n')+'\r\n');
   }
   const before=JSON.stringify(pages),out=await exportOcrDocumentDocx({documentFingerprint:'corpus-'+n,createdAt:'2026-12-10',engineId:'tesseract-js',profileId:'default',diagnostics:[],pages});
   expect(out.fatal).toBe(false);expect(out.sourcePageCount).toBe(2);
   const xml=await(await JSZip.loadAsync(out.bytes)).file('word/document.xml')!.async('string');
   const body=new DOMParser().parseFromString(xml,'application/xml').getElementsByTagNameNS(ns,'body')[0];
   expect(direct(body,'tbl').map(t=>direct(t,'tr').map(r=>direct(r,'tc').map(text)))).toEqual(expected);
   const prose=direct(body,'p').map(text).join(' ');
   for(let p=0;p<2;p++)expect(prose.split('SOURCE CONTROL '+n+' PAGE '+p)).toHaveLength(2);
   expect(JSON.stringify(pages)).toBe(before);
   const folder='test-results/docx-mega/native-'+(n+1);await mkdir(folder,{recursive:true});
   await Promise.all([writeFile(folder+'/source.pdf',input),writeFile(folder+'/editable.docx',out.bytes),writeFile(folder+'/expected.json',JSON.stringify(expected)),...expected.map((rows,index)=>writeFile(folder+'/table-'+(index+1)+'.csv',formatTableCsv(rows)))]);
  }finally{await doc.destroy();}
 },30000);
});
