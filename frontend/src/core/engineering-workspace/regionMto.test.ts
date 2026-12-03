import { describe,expect,it } from 'vitest';
import { buildMtoGrid,checkedMtoGeometry,reviewMtoRows,suggestedMtoColumns } from './regionMto';
import type { EngineeringObject } from './projectCodec';
import type { VerifiedTableDraft } from '@/core/ocr/verified-table/verifiedTableTypes';

const pipe=(id:string,branchName:string,pageNumber=2):EngineeringObject=>({
  id,origin:'vector',type:'line',pageNumber,rect:{x:10,y:10,width:10,height:0},createdAt:1,updatedAt:1,
  data:{isPipeRun:true,branchName,points:[10,10,20,10],coordinateSpace:'page'},
});
const fixture=(extra?: string)=>{
  const values=[['Tag','Description','Qty'],['L-01','Pipe','6.50'],['L-02','Bend','2'],['','Flange','1'],
    ...(extra?[[extra,'Spare','1']]:[])];
  const native=new Map<string,string>();
  const table:VerifiedTableDraft={width:300,height:values.length*20,recognitionStatus:'complete',rows:values.map((row,y)=>row.map((str,x)=>{
    const id=`${y}:${x}`;
    if(str)native.set(id,str);
    return {id,text:!str?'L-03':str,sourceRect:{x:x*100,y:y*20,width:100,height:20},status:'candidate'};
  }))};
  return {native,table};
};

describe('region material-table handoff',()=>{
  it('links exact page-local native tags and loads only the checked row IDs',()=>{
    const {native,table}=fixture();
    const grid=buildMtoGrid(table,native);
    const cols=suggestedMtoColumns(grid.columns);
    const rows=reviewMtoRows(grid,cols,[pipe('eng-1','L-01'),pipe('eng-2','L-02'),pipe('eng-3','L-03'),pipe('eng-other','L-02',1)],2);
    expect(rows.map(({tag,tagEvidence,quantity,link})=>[tag,tagEvidence,quantity,link?.id])).toEqual([
      ['L-01','PDF text','6.50','eng-1'],['L-02','PDF text','2','eng-2'],['L-03','OCR candidate','1',undefined],
    ]);
    expect(checkedMtoGeometry(rows,[])).toBeNull();
    expect(checkedMtoGeometry(rows,[3])).toEqual({ids:['eng-2'],view:'piping'});
    expect(checkedMtoGeometry(rows,[3,4])).toBeNull();
  });
  it('withholds duplicate rows, ambiguous objects and fuzzy tag matches',()=>{
    const {native,table}=fixture('L-01');
    const grid=buildMtoGrid(table,native);
    const rows=reviewMtoRows(grid,suggestedMtoColumns(grid.columns),
      [pipe('eng-1','L-01'),pipe('eng-2','L-02'),pipe('eng-3','L-02'),pipe('eng-4','l-03')],2);
    expect(rows.every(row=>!row.link)).toBe(true);
    expect(rows.map(r=>r.status)).toEqual(['Repeated tag in this table','Multiple matching Canvas objects on this page',
      'OCR candidate must be verified separately','Repeated tag in this table']);
    expect(suggestedMtoColumns(['Tag','Line No.','Qty']).tag).toBe(-1);
  });
  it('rejects an incomplete grid instead of assigning a loose row',()=>{
    const {native,table}=fixture();
    table.rows[2].pop();
    expect(()=>buildMtoGrid(table,native)).toThrow(/complete ruled grid/);
  });
});
