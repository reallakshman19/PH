import {describe,it,expect} from 'vitest';
import {detectOcrTables} from '../tables/ocrTableDetector';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import {invertAffineMatrix} from '../../cad-geometry/matrix';
import type {OcrAffineTransform,OcrWord} from '../types';
const words:OcrWord[]=[['TAG','PRESSURE','TEMP'],['P01','+12.50','200'],['P02','−12.50','125']].flatMap((row,y)=>row.map((text,x)=>({id:y+'-'+x,text,normalizedText:text,pageIndex:0,confidence:1,bbox:{x:30+100*x,y:40+20*y,width:40,height:9}})));
const expected=[['TAG','PRESSURE','TEMP'],['P01','+12.50','200'],['P02','−12.50','125']];
describe('physical raster table reading order',()=>{
 for(const transform of [[1,0,0,-1,20,600],[0,1,1,0,20,30],[-1,0,0,1,600,30],[0,-1,-1,0,600,600]] as OcrAffineTransform[])it('retains signed row ownership for '+transform.join(','),()=>{
  const inverse=invertAffineMatrix([...transform])!;
  const source=words.map(w=>({...w,bbox:projectRectWithAffineTransform(w.bbox,inverse)}));
  const tables=detectOcrTables({words:source,pageIndex:0,pageWidth:600,pageHeight:600,viewportTransform:transform});
  expect(tables).toHaveLength(1);
  expect(tables[0].rows.map(row=>row.cells.map(cell=>cell.text))).toEqual(expected);
  expect(tables[0].rows[1].cells[1].wordIds).toEqual(['1-1']);
  expect(projectRectWithAffineTransform(tables[0].rows[1].cells[1].bbox,transform).y).toBe(60);
 });
});
