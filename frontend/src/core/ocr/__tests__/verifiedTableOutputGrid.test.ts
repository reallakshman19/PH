import {describe,it,expect} from 'vitest';
import {createVerifiedTableOutputGrid} from '../verified-table/verifiedTableOutputGrid';
import {verifiedTableToWriter} from '../verified-table/verifiedTableToWriter';
import {adjustColumnDivider,adjustRowDivider} from '../tables/tableGridGeometry';
import {createOcrRegion} from '../ocrRegionModel';
import type {VerifiedTableDraft} from '../verified-table/verifiedTableTypes';
const draft:VerifiedTableDraft={width:300,height:200,recognitionStatus:'partial',rows:[0,1].map(r=>[0,1].map(c=>({
 id:r+':'+c,text:r+':'+c,status:'candidate',sourceRect:{x:c*150,y:r*100,width:150,height:100}
})))};
describe('existing OCR boundary adjuster for Writer output',()=>{
 it('changes output dimensions without changing original source crop or corrected values',()=>{
  const before=JSON.stringify(draft);
  const grid=adjustRowDivider(adjustColumnDivider(createVerifiedTableOutputGrid(draft),0,190),0,120);
  const region=createOcrRegion({id:'r',documentFingerprint:'d',pageIndex:0,mode:'table',bbox:{x:0,y:0,width:300,height:200}});
  const {element}=verifiedTableToWriter(region,draft,c=>c.id==='0:1'?'001':c.text,undefined,grid);
  expect(element.tableData?.columns.map(c=>c.width)).toEqual([190,110]);
  expect(element.tableData?.rows.map(r=>r.height)).toEqual([120,80]);
  expect(element.tableData?.rows[0].cells[1].text).toBe('001');
  expect(JSON.stringify(draft)).toBe(before);
 });
});
