import JSZip from 'jszip';
import { wideBatch } from './chartBatch';
import { formatValue,sampleValues,type ChartDraft } from './manualChart';
import type { WriterTableData } from '../writer-v2/types';
export type ChartCell=string|number|null;
export function chartMatrix(d:ChartDraft):{headers:string[];rows:ChartCell[][]}{
 const dual=d.samples.some(s=>s.yAxis==='right'),category=d.samples.some(s=>s.category!==undefined),pie=d.samples.some(s=>s.pieShare!==undefined),warned=d.samples.some(s=>s.warning);
 return {headers:['Series',d.x.label||'X',d.y.label||'Y',...(dual?[d.yRight?.label||'Y right']:[]),...(category?['Category']:[]),...(pie?['Pie share (%)']:[]),'Method',...(warned?['Warning']:[])],
 rows:d.samples.map(s=>{const v=sampleValues(d,s);return [s.series,v.x,s.yAxis==='right'?null:v.y,...(dual?[s.yAxis==='right'?v.y:null]:[]),...(category?[s.category??'']:[]),...(pie?[s.pieShare??null]:[]),s.method??'manual',...(warned?[s.warning??'']:[])];})};
}
export function chartWriterTable(d:ChartDraft,width:number,wide=false):WriterTableData{
 const {headers,rows}=(wide?wideBatch(d):null)??chartMatrix(d);
 return {hasHeaderRow:true,columns:headers.map((label,i)=>({id:'chart-col-'+i,label,width:width/headers.length})),
 rows:rows.map((row,i)=>({id:'chart-row-'+i,cells:row.map((v,j)=>({id:'chart-cell-'+i+'-'+j,text:typeof v==='number'?formatValue(v):v??''}))})),
 defaultCellStyle:{fontSize:10,padding:3},headerCellStyle:{bold:true,backgroundColor:'#E8EDF3'}};
}
export function excelColumn(index:number):string{
 let name='',n=index+1;
 while(n>0){n--;name=String.fromCharCode(65+n%26)+name;n=Math.floor(n/26);}
 return name;
}
const xml=(s:string)=>Array.from(s).filter(c=>{const n=c.codePointAt(0)??0;return n===9||n===10||n===13||(n>=32&&n<=0xd7ff)||(n>=0xe000&&n<=0xfffd)||n>=0x10000;}).join('').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
/** Minimal standards-based XLSX with numeric cells and inline strings.
 * No macros, external links, formulas or new packages. */
export async function chartXlsx(d:ChartDraft,wide=false):Promise<Uint8Array>{
 const {headers,rows}=(wide?wideBatch(d):null)??chartMatrix(d),zip=new JSZip();
 const sheet=[headers,...rows].map((row,i)=>'<row r="'+(i+1)+'">'+row.map((v,j)=>{
  const r=excelColumn(j)+(i+1);
  if(v===null)return '<c r="'+r+'"/>';
  if(typeof v==='number')return Number.isFinite(v)?'<c r="'+r+'"><v>'+v+'</v></c>':'<c r="'+r+'"/>';
  return '<c r="'+r+'" t="inlineStr"><is><t xml:space="preserve">'+xml(v)+'</t></is></c>';
 }).join('')+'</row>').join('');
 zip.file('[Content_Types].xml','<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
 zip.file('_rels/.rels','<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
 zip.file('xl/workbook.xml','<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Chart Data" sheetId="1" r:id="rId1"/></sheets></workbook>');
 zip.file('xl/_rels/workbook.xml.rels','<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
 zip.file('xl/worksheets/sheet1.xml','<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'+sheet+'</sheetData></worksheet>');
 return zip.generateAsync({type:'uint8array',compression:'DEFLATE'});
}
