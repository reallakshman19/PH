import {describe,it,expect} from 'vitest';
import {inspectCellInk} from '../../tables/cellInk';
import {missingInkCells,appendSparseCellReadings,sparseTableRegion} from '../sparseCellRecovery';
import type {TesseractTextNode,TesseractRecognizeData} from '../tesseractJsEngine';
const box={x:0,y:0,width:20,height:20},gray=()=>new Uint8Array(400).fill(240);
const cell=(x:number,kind:'visible-ink'|'quiet-interior'='visible-ink')=>({box:{...box,x},kind,sampleCount:256,darkCount:20,minGray:10,maxGray:240});
const word=(x:number,text='25'):TesseractTextNode=>({text,bbox:{x0:x,y0:4,x1:x+6,y1:12},confidence:95});
const primary:TesseractRecognizeData={text:'original',blocks:[{text:'original',paragraphs:[{lines:[{words:[word(3,'original')]}]}]}]};
const confidence=()=>95;
describe('source aware sparse table recovery',()=>{
 it('CF1 quiet interior never triggers OCR and faint contrast remains uncertain',()=>{const a=gray();expect(inspectCellInk(a,20,20,box,2)?.kind).toBe('quiet-interior');a[210]=205;expect(inspectCellInk(a,20,20,box,2)?.kind).toBe('uncertain');expect(missingInkCells([cell(0,'quiet-interior')],[])).toEqual([]);});
 it('CF2 visible ink with no source reading is a retry candidate',()=>{const a=gray();a.fill(90,205,215);expect(inspectCellInk(a,20,20,box,2)?.kind).toBe('visible-ink');expect(missingInkCells([cell(0),cell(20)],[word(3)])).toEqual([cell(20)]);});
 it('CF3 primary boundary-crossing and unpositioned readings are preserved',()=>{expect(missingInkCells([cell(0),cell(20)],[word(17)])).toEqual([]);expect(missingInkCells([cell(20)],[{text:'unknown'}])).toEqual([]);});
 it('CF4 only uniquely contained missing-cell readings are appended',()=>{const r=appendSparseCellReadings(primary,[word(23),word(17,'crossing')],[cell(20)],confidence);expect(r.blocks).toHaveLength(2);expect(r.blocks?.[1].text).toBe('25');expect(r.blocks?.[0]).toBe(primary.blocks?.[0]);});
 it('CF5 competing ownership and weak readings cannot create an addition',()=>{expect(appendSparseCellReadings(primary,[word(23)],[cell(20),cell(20)],confidence)).toBe(primary);expect(appendSparseCellReadings(primary,[word(23)],[cell(20)],()=>40)).toBe(primary);});
 it('GF1 bounded single regional retry chooses measured missing cells',()=>{expect(sparseTableRegion([cell(20)],[{...box,x:20},{...box,x:50}])).toEqual({left:20,top:0,width:20,height:20});expect(sparseTableRegion([],[])).toBeUndefined();});
 it('GF2 source pixels and primary reading unchanged; invalid region yields no evidence',()=>{const a=gray(),before=a.slice(),original=JSON.stringify(primary);inspectCellInk(a,20,20,box,2);appendSparseCellReadings(primary,[word(23)],[cell(20)],confidence);expect(a).toEqual(before);expect(JSON.stringify(primary)).toBe(original);expect(inspectCellInk(a,20,20,{...box,x:-10},2)).toBeUndefined();});
});
