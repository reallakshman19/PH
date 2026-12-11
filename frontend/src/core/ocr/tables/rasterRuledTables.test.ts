import {describe,it,expect} from 'vitest';
import {rasterRuledTables,type RasterRuleEvidence} from './rasterRuledTables';
import type {OcrEnginePageInput} from '../engines/ocrEngineContract';
import {importOcrTable} from '../ocrTableImport';
import type {OcrWord} from '../types';
const page:OcrEnginePageInput={pageIndex:0,width:600,height:700,rasterWidth:600,rasterHeight:700,imageBytes:new Uint8Array(),pixelToPdfTransform:[1,0,0,-1,0,700],viewportTransform:[1,0,0,-1,0,700]};
const h=(y:number)=>({x1:40,y1:y,x2:340,y2:y}),v=(x:number,y=100)=>({x1:x,y1:y,x2:x,y2:220});
const evidence:RasterRuleEvidence={tolerance:1,components:[{region:{x:40,y:100,width:300,height:120},lines:[...([100,140,180,220].map(h)),...([40,140,240,340].map(x=>v(x)))]}]};
const vals=['TAG','PRESSURE','TEMP','P001','001.50','200','P002','−12.5','125'];
const word=(text:string,i:number):OcrWord=>({id:'w'+i,pageIndex:0,text,normalizedText:text,confidence:.8,bbox:{x:47+i%3*100,y:700-(110+Math.floor(i/3)*40)-10,width:55,height:10}});
const words=vals.map(word);
describe('whole-page physical raster table topology',()=>{
 it('CF retains exact engineering cells with unique word ownership',()=>{const t=rasterRuledTables(page,words,evidence)[0];expect(t.rows.map(r=>r.cells.map(c=>c.text))).toEqual([vals.slice(0,3),vals.slice(3,6),vals.slice(6)]);expect(t.rows[2].cells[1].wordIds).toEqual(['w7']);expect(t.rect).toEqual({x:40,y:480,width:300,height:120});});
 it('CF keeps merged header from measured missing interior rules',()=>{const merged={...evidence,components:[{...evidence.components[0],lines:[h(100),h(140),h(180),h(220),v(40),v(140,140),v(240,140),v(340)]}]};const t=rasterRuledTables(page,[words[0],...words.slice(3)],merged)[0];expect(t.rows[0].cells).toHaveLength(1);expect(t.rows[0].cells[0].colSpan).toBe(3);});
 it('CF ambiguous duplicate or crossing word is not assigned to a grid',()=>{expect(rasterRuledTables(page,[...words,{...words[0],bbox:words[1].bbox}],evidence)).toEqual([]);expect(rasterRuledTables(page,[...words,{...word('CROSS',10),bbox:{x:10,y:580,width:100,height:10}}],evidence)).toEqual([]);});
 it('GF keeps editable empty cell and excludes outside/foreign prose',()=>{const t=rasterRuledTables(page,[...words.filter(w=>w.id!=='w4'),{...word('NOTE',20),bbox:{x:20,y:20,width:40,height:10}},{...words[4],pageIndex:1}],evidence)[0];expect(t.rows[1].cells[1]).toMatchObject({text:'',confidence:0,wordIds:[]});expect(t.wordIds).toHaveLength(8);});
 it('GF missing transform or competing grids leave original recognition available',()=>{expect(rasterRuledTables({...page,pixelToPdfTransform:undefined},words,evidence)).toEqual([]);expect(rasterRuledTables(page,words,{...evidence,components:[...evidence.components,...evidence.components]})).toEqual([]);expect(words.map(w=>w.text)).toEqual(vals);});
});

describe('ruled raster Writer import custody',()=>{
 const toWriter=(source:OcrWord[],rules=evidence)=>{const table=rasterRuledTables(page,source,rules)[0];return {table,writer:importOcrTable(table,{viewportTransform:page.viewportTransform}).data};};
 it('CF preserves signed and leading zero readings in logical editable cells',()=>{const {writer}=toWriter(words);expect(writer.rows[1].cells[1].text).toBe('001.50');expect(writer.rows[2].cells[1].text).toBe('−12.5');});
 it('CF preserves physical merge without phantom editable reading in covered slots',()=>{const merged={...evidence,components:[{...evidence.components[0],lines:[h(100),h(140),h(180),h(220),v(40),v(140,140),v(240,140),v(340)]}]};const {writer}=toWriter([words[0],...words.slice(3)],merged);expect(writer.rows[0].cells[0].colSpan).toBe(3);expect(writer.rows[0].cells[1].mergedInto).toEqual({rowIndex:0,columnIndex:0});expect(writer.rows[0].cells[1].text).toBe('');});
 it('CF rejects word straddling a real internal divider from automatic cell claim',()=>{const crossing={...words[0],bbox:{x:120,y:580,width:40,height:10}};expect(rasterRuledTables(page,[crossing,...words.slice(1)],evidence)).toEqual([]);});
 it('GF measured horizontal ink clearance and physical row height survive',()=>{const {writer}=toWriter(words);expect(writer.rows.map(r=>r.height)).toEqual([40,40,40]);expect(writer.rows[1].cells[1].style?.sourceInsets?.left).toBe(7);});
 it('GF empty recognized cell remains editable and warning distinguishes unread from blank',()=>{const {table,writer}=toWriter(words.filter(w=>w.id!=='w4'));expect(writer.rows[1].cells[1].text).toBe('');expect(writer.rows[1].cells[1].style?.sourceInsets).toBeUndefined();expect(table.readingWarnings?.join(' ')).toContain('blank from unread');});
});
