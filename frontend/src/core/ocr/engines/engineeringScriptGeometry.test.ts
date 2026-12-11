import {describe,it,expect} from 'vitest';
import {inferEngineeringScripts} from './engineeringScriptGeometry';
import {tesseractDataToOcrPageResult} from './tesseractJsEngine';
const glyph=(text:string,x0:number,y0:number,x1:number,y1:number)=>({text,bbox:{x0,y0,x1,y1}});
// Actual Tesseract 5.5.0 hOCR character boxes, frozen reference PDF page 2, 600 DPI.
const exponent=[glyph('1',162,2220,213,2304),glyph('0',231,2218,290,2306),glyph('2',303,2218,337,2266)];
const subscript=[glyph('H',161,2472,226,2556),glyph('2',243,2508,277,2556),glyph('0',290,2470,368,2558)];
describe('physical script reading',()=>{
 it('CF: proposes source-supported exponent, preserving raw reading through production adapter',()=>{
  const result=tesseractDataToOcrPageResult({data:{words:[{text:'102',confidence:99,bbox:{x0:162,y0:2218,x1:337,y1:2306},symbols:exponent}]},page:{pageIndex:0,width:600,height:800,imageBytes:new Uint8Array(),pixelToPdfTransform:[.12,0,0,-.12,0,800]},language:'eng',detectTables:false});
  expect(result.words?.[0].text).toBe('102');expect(result.words?.[0].engineeringScriptAlternative?.text).toBe('10²');
 });
 it('CF: recovers script position without inventing a zero-to-letter correction',()=>{
  expect(inferEngineeringScripts('H20',subscript)?.text).toBe('H₂0');
 });
 it('GF: full-height digits, mismatched glyph identity and absent geometry are not modified',()=>{
  expect(inferEngineeringScripts('102',[...exponent.slice(0,2),glyph('2',303,2218,337,2306)])).toBeUndefined();
  expect(inferEngineeringScripts('10?',exponent)).toBeUndefined();expect(inferEngineeringScripts('102',undefined)).toBeUndefined();
 });
});
