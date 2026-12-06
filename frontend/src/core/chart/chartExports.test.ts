import { describe,it,expect } from 'vitest';
import JSZip from 'jszip';
import { chartCsv,newChartDraft } from './manualChart';
import { decodeChartDraft,readChartJson } from './chartCodec';
import { appendPastedRows } from './chartEditing';
import { batchSamples,wideBatchCsv } from './chartBatch';
import { chartMatrix,chartWriterTable,chartXlsx,excelColumn } from './chartExports';
describe('chart persistence and exports',()=>{
 it('uses Excel column names beyond Z',()=>{expect([0,25,26,51,52,701,702].map(excelColumn)).toEqual(['A','Z','AA','AZ','BA','ZZ','AAA']);});
 it('preserves round-trip precision in long and wide CSV, Writer, and numeric XLSX',async()=>{
  const x='1234567890.12345',y='0.123456789012345';
  const d=appendPastedRows(newChartDraft(),x+'\t'+y+'\n0\t','A','left');
  d.samples=d.samples.map((s,i)=>({...s,batchId:'precision',queryAxis:'x',queryValue:i===0?Number(x):0}));
  expect.soft(chartCsv(d).split('\r\n').slice(1,-1)).toEqual([
   '"A",'+x+','+y+',"manual"','"A",0,,"manual"',
  ]);
  expect.soft(wideBatchCsv(d)?.split('\r\n').slice(1,-1)).toEqual(['0,',x+','+y]);
  expect.soft(chartWriterTable(d,400).rows.map(r=>r.cells.map(c=>c.text))).toEqual([
   ['A',x,y,'manual'],['A','0','','manual'],
  ]);
  expect.soft(chartWriterTable(d,400,true).rows.map(r=>r.cells.map(c=>c.text))).toEqual([['0',''],[x,y]]);
  for(const [wide,xCell,yCell] of [[false,'B2','C2'],[true,'A3','B3']] as const){
   const zip=await JSZip.loadAsync(await chartXlsx(d,wide));
   const sheet=await zip.file('xl/worksheets/sheet1.xml')!.async('string');
   expect(sheet).toContain('<c r="'+xCell+'"><v>'+x+'</v></c>');
   expect(sheet).toContain('<c r="'+yCell+'"><v>'+y+'</v></c>');
  }
 });
 it('exports inverse batch in physical units with nulls preserved in native Writer and XLSX',async()=>{
  const d=newChartDraft();d.x={label:'Moment (ft-lb)',scale:'linear',multiplier:1000,anchors:[{point:{x:0,y:1},value:'0'},{point:{x:1,y:1},value:'100'}]};d.y={label:'Pressure (psi)',scale:'linear',multiplier:1000,anchors:[{point:{x:0,y:1},value:'0'},{point:{x:0,y:0},value:'10'}]};
  d.samples=batchSamples(d,[{id:'a',name:'A',color:'#000000',segments:[{kind:'line',a:{x:0,y:0},b:{x:1,y:1}}]},{id:'b',name:'B',color:'#000000',segments:[{kind:'line',a:{x:.2,y:.4},b:{x:.6,y:.8}}]}],'y',[5000,9000],'left','inverse');
  const table=chartWriterTable(d,400,true);
  expect(table.columns.map(c=>c.label)).toEqual(['Pressure (psi)','A','B']);
  expect(table.rows[0].cells.map(c=>c.text)).toEqual(['5000','50000','30000']);
  expect(table.rows[1].cells[2].text).toBe('');
  const zip=await JSZip.loadAsync(await chartXlsx(d,true));const sheet=await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  expect(sheet).toContain('<c r="A2"><v>5000</v></c>');expect(sheet).toContain('<c r="B2"><v>50000</v></c>');expect(sheet).toContain('<c r="C3"/>');
 });

 it('keeps unavailable curve readings as warned editable samples and continues the other curves',()=>{
  const d=newChartDraft();
  d.x={label:'X',scale:'linear',anchors:[{point:{x:0,y:1},value:'0'},{point:{x:1,y:1},value:'10'}]};
  d.y={label:'Y',scale:'linear',anchors:[{point:{x:0,y:1},value:'0'},{point:{x:0,y:0},value:'10'}]};
  const broken={id:'bad',color:'#000',get segments():never{throw new Error('Curve unavailable');}};
  d.samples=batchSamples(d,[broken,{id:'ok',color:'#000',segments:[{kind:'line',a:{x:0,y:1},b:{x:1,y:0}}]}],'x',[5],'left','partial');
  expect(d.samples).toHaveLength(2);
  expect(d.samples[0]).toMatchObject({located:false,warning:expect.stringContaining('Curve unavailable')});
  expect(chartMatrix(d).rows[0][2]).toBeNull();
  expect(chartMatrix(d).rows[1][2]).toBeCloseTo(5);
  expect(chartMatrix(d).headers.at(-1)).toBe('Warning');
  expect(readChartJson(JSON.stringify({version:1,draft:d}))?.samples[0].warning).toContain('Curve unavailable');
 });
 it('round trips partial and dual-axis data without review requirements',()=>{const d=appendPastedRows(newChartDraft(),'1\t\n\t20','A','right');expect(readChartJson(JSON.stringify({version:1,draft:d}))).toEqual(d);});
 it('rejects malformed JSON without affecting existing data',()=>{expect(readChartJson('{')).toBeNull();expect(decodeChartDraft({samples:[null]})).toBeNull();});
 it('creates an editable native Writer table with blank cells',()=>{const d=appendPastedRows(newChartDraft(),'1\t','A','left');const table=chartWriterTable(d,400);expect(table.columns.map(c=>c.label)).toEqual(['Series','X','Y','Method']);expect(table.rows[0].cells.map(c=>c.text)).toEqual(['A','1','','manual']);});
 it('maintains numeric types in the export matrix',()=>{const d=appendPastedRows(newChartDraft(),'1\t2','A','left');expect(chartMatrix(d).rows[0]).toEqual(['A',1,2,'manual']);});
 it('creates XLSX with numeric cells and safe inline strings',async()=>{const d=appendPastedRows(newChartDraft(),'1\t2','=A&B','left');const blob=await chartXlsx(d);const zip=await JSZip.loadAsync(blob);const sheet=await zip.file('xl/worksheets/sheet1.xml')!.async('string');expect(sheet).toContain('<c r="B2"><v>1</v></c>');expect(sheet).toContain('=A&amp;B');expect(sheet).not.toContain('<f>');});
});
