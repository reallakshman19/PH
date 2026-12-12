import {describe,it,expect} from 'vitest';
import {rasterRuledTables,type RasterRuleEvidence} from './rasterRuledTables';
import type {OcrEnginePageInput} from '../engines/ocrEngineContract';
import {importOcrTable} from '../ocrTableImport';
import type {OcrWord} from '../types';
import {structureRecognizedOcrPage} from '../layout/ocrRecognizedStructure';
import {tesseractDataToOcrPageResult} from '../engines/tesseractJsEngine';
const page:OcrEnginePageInput={pageIndex:0,width:600,height:700,rasterWidth:600,rasterHeight:700,imageBytes:new Uint8Array(),pixelToPdfTransform:[1,0,0,-1,0,700],viewportTransform:[1,0,0,-1,0,700]};
const h=(y:number)=>({x1:40,y1:y,x2:340,y2:y}),v=(x:number,y=100)=>({x1:x,y1:y,x2:x,y2:220});
const evidence:RasterRuleEvidence={tolerance:1,components:[{region:{x:40,y:100,width:300,height:120},lines:[...([100,140,180,220].map(h)),...([40,140,240,340].map(x=>v(x)))]}]};
const vals=['TAG','PRESSURE','TEMP','P001','001.50','200','P002','−12.5','125'];
const word=(text:string,i:number):OcrWord=>({id:'w'+i,pageIndex:0,text,normalizedText:text,confidence:.8,bbox:{x:47+i%3*100,y:700-(110+Math.floor(i/3)*40)-10,width:55,height:10}});
const words=vals.map(word);
describe('whole-page physical raster table topology',()=>{
 it('CF retains exact engineering cells with unique word ownership',()=>{const t=rasterRuledTables(page,words,evidence)[0];expect(t.rows.map(r=>r.cells.map(c=>c.text))).toEqual([vals.slice(0,3),vals.slice(3,6),vals.slice(6)]);expect(t.rows[2].cells[1].wordIds).toEqual(['w7']);expect(t.rect).toEqual({x:40,y:480,width:300,height:120});});
 it('CF keeps merged header from measured missing interior rules',()=>{const merged={...evidence,components:[{...evidence.components[0],lines:[h(100),h(140),h(180),h(220),v(40),v(140,140),v(240,140),v(340)]}]};const t=rasterRuledTables(page,[words[0],...words.slice(3)],merged)[0];expect(t.rows[0].cells).toHaveLength(1);expect(t.rows[0].cells[0].colSpan).toBe(3);});
 it('CF duplicate IDs remain ambiguous; an outer-crossing word does not remove the existing grid',()=>{
  expect(rasterRuledTables(page,[...words,{...words[0],bbox:words[1].bbox}],evidence)).toEqual([]);
  const cross={...word('CROSS',10),bbox:{x:10,y:580,width:100,height:10}};
  const t=rasterRuledTables(page,[...words,cross],evidence)[0];
  expect(t.wordIds).toEqual(words.map(w=>w.id));expect(t.readingWarnings?.join(' ')).toContain('1 recognized word(s) cross');
 });
 it('GF keeps editable empty cell and excludes outside/foreign prose',()=>{const t=rasterRuledTables(page,[...words.filter(w=>w.id!=='w4'),{...word('NOTE',20),bbox:{x:20,y:20,width:40,height:10}},{...words[4],pageIndex:1}],evidence)[0];expect(t.rows[1].cells[1]).toMatchObject({text:'',confidence:0,wordIds:[]});expect(t.wordIds).toHaveLength(8);});
 it('GF missing transform or competing grids leave original recognition available',()=>{expect(rasterRuledTables({...page,pixelToPdfTransform:undefined},words,evidence)).toEqual([]);expect(rasterRuledTables(page,words,{...evidence,components:[...evidence.components,...evidence.components]})).toEqual([]);expect(words.map(w=>w.text)).toEqual(vals);});
});

describe('ruled raster Writer import custody',()=>{
 const toWriter=(source:OcrWord[],rules=evidence)=>{const table=rasterRuledTables(page,source,rules)[0];return {table,writer:importOcrTable(table,{viewportTransform:page.viewportTransform}).data};};
 it('CF preserves signed and leading zero readings in logical editable cells',()=>{const {writer}=toWriter(words);expect(writer.rows[1].cells[1].text).toBe('001.50');expect(writer.rows[2].cells[1].text).toBe('−12.5');});
 it('CF preserves physical merge without phantom editable reading in covered slots',()=>{const merged={...evidence,components:[{...evidence.components[0],lines:[h(100),h(140),h(180),h(220),v(40),v(140,140),v(240,140),v(340)]}]};const {writer}=toWriter([words[0],...words.slice(3)],merged);expect(writer.rows[0].cells[0].colSpan).toBe(3);expect(writer.rows[0].cells[1].mergedInto).toEqual({rowIndex:0,columnIndex:0});expect(writer.rows[0].cells[1].text).toBe('');});
 it('CF leaves internal crossing word unclaimed, keeps measured cells and all other literals',()=>{
  const crossing={...words[0],bbox:{x:120,y:580,width:40,height:10}},source=[crossing,...words.slice(1)];
  const t=rasterRuledTables(page,source,evidence)[0];
  expect(t.rows.map(r=>r.cells.length)).toEqual([3,3,3]);expect(t.wordIds).toEqual(words.slice(1).map(w=>w.id));
  expect(t.rows.flatMap(r=>r.cells.map(c=>c.text))).toEqual(['',...vals.slice(1)]);
  expect(t.readingWarnings?.join(' ')).toContain('retained outside cell ownership');
  const rect={x:10,y:480,width:400,height:140};
  const blocks=structureRecognizedOcrPage({pageIndex:0,width:600,height:700,words:source,lines:[],detectTables:true,ruledTables:[t],blocks:[{id:'source',type:'paragraph',pageIndex:0,rect,text:source.map(w=>w.text).join(' '),wordIds:source.map(w=>w.id)}]});
  expect(blocks.filter(b=>b.type==='table')).toHaveLength(1);
  expect(blocks.find(b=>b.type==='paragraph')).toMatchObject({text:crossing.text,wordIds:[crossing.id]});
  expect(blocks.flatMap(b=>b.wordIds??[]).sort()).toEqual(source.map(w=>w.id).sort());
  expect(source[0]).toEqual(crossing);
 });
 it('GF measured horizontal ink clearance and physical row height survive',()=>{const {writer}=toWriter(words);expect(writer.rows.map(r=>r.height)).toEqual([40,40,40]);expect(writer.rows[1].cells[1].style?.sourceInsets?.left).toBe(7);});
 it('GF empty recognized cell remains editable and warning distinguishes unread from blank',()=>{const {table,writer}=toWriter(words.filter(w=>w.id!=='w4'));expect(writer.rows[1].cells[1].text).toBe('');expect(writer.rows[1].cells[1].style?.sourceInsets).toBeUndefined();expect(table.readingWarnings?.join(' ')).toContain('blank from unread');});
});

it('retains repeated ambiguous internal readings as residual text, without a second inferred table',()=>{
 const crossing=words.filter((_,i)=>i%3===0).map(w=>({...w,bbox:{...w.bbox,x:120,width:40}}));
 const input=words.map(w=>crossing.find(c=>c.id===w.id)??w);
 const table=rasterRuledTables(page,input,evidence)[0];
 expect(table.rows.flatMap(r=>r.cells).length).toBe(9);expect(table.wordIds).toHaveLength(6);
 const blocks=structureRecognizedOcrPage({pageIndex:0,width:600,height:700,words:input,lines:[],detectTables:true,ruledTables:[table],blocks:[{id:'src',type:'paragraph',pageIndex:0,rect:table.rect,text:input.map(w=>w.text).join(' '),wordIds:input.map(w=>w.id)}]});
 expect(blocks.filter(b=>b.type==='table')).toHaveLength(1);
 expect(blocks.flatMap(b=>b.wordIds??[]).sort()).toEqual(input.map(w=>w.id).sort());
});

describe('physical grid survives sparse recognition',()=>{
 const cells=(table:ReturnType<typeof rasterRuledTables>[number])=>table.rows.flatMap(r=>r.cells);
 it('CF1: measured grid stays editable with zero recognized words, not asserted as blank',()=>{
  const [table]=rasterRuledTables(page,[],evidence);
  expect(cells(table)).toHaveLength(9);expect(table.verificationStatus).toBe('draft');
  expect(cells(table).every(c=>c.text===''&&c.confidence===0&&!c.wordIds?.length)).toBe(true);
  expect(table.readingWarnings?.join(' ')).toContain('distinguish blank from unread');
 });
 it('CF2: one to three actual readings retain physical topology and unique ownership',()=>{
  for(const count of [1,2,3]){
   const [table]=rasterRuledTables(page,words.slice(0,count),evidence);
   expect(cells(table)).toHaveLength(9);expect(table.wordIds).toEqual(words.slice(0,count).map(w=>w.id));
   expect(cells(table).slice(0,count).map(c=>c.text)).toEqual(vals.slice(0,count));
  }
 });
 it('CF3: competing duplicate frames cannot duplicate an empty grid',()=>{
  expect(rasterRuledTables(page,[],{...evidence,components:[...evidence.components,...evidence.components]})).toEqual([]);
 });
 it('CF4: geometry-only whole-page result is partial and plain unlocated OCR text survives',()=>{
  const result=tesseractDataToOcrPageResult({page,data:{text:'unlocated reading',rasterRuleEvidence:evidence},language:'eng'});
  expect(result.status).toBe('partial');expect(result.unlocatedText).toEqual(['unlocated reading']);
  expect(result.blocks.filter(b=>b.type==='table')).toHaveLength(1);
  const empty=tesseractDataToOcrPageResult({page,data:{text:'',rasterRuleEvidence:evidence},language:'eng'});
  expect(empty.status).toBe('partial');expect(empty.blocks.filter(b=>b.type==='table')).toHaveLength(1);
 });
 it('CF5: sparse grid is not inferred without a transform or coherent physical rules',()=>{
  expect(rasterRuledTables({...page,pixelToPdfTransform:undefined},[],evidence)).toEqual([]);
  expect(rasterRuledTables(page,[],{...evidence,components:[{...evidence.components[0],lines:[h(100),v(40)]}]})).toEqual([]);
 });
 it('GF1: all prior populated readings and source evidence stay unchanged',()=>{
  const before=JSON.stringify([words,evidence]);const [table]=rasterRuledTables(page,words,evidence);
  expect(cells(table).map(c=>c.text)).toEqual(vals);expect(JSON.stringify([words,evidence])).toBe(before);
 });
 it('GF2: measured empty cells remain editable through the existing table importer',()=>{
  const [table]=rasterRuledTables(page,[],evidence);
  const writer=importOcrTable(table,{viewportTransform:page.viewportTransform,useFirstRowAsHeader:false}).data;
  expect(writer.rows).toHaveLength(3);expect(writer.rows.every(row=>row.cells.length===3&&row.cells.every(c=>c.text===''))).toBe(true);
 });
});
