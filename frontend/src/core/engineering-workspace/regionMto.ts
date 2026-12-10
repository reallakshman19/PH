import { getCanvasGeometryKind } from '@/core/cad-modeling/canvasPresentation';
import type { GuidedRegionOcrResult } from '@/core/ocr/guidedRegionOcr';
import { importOcrTable } from '@/core/ocr/ocrTableImport';
import { tableRowsForCsv } from '@/core/writer-v2/table-pro/tableCsv';
import type { OcrTableBlock } from '@/core/ocr/types';
import type { VerifiedTableDraft } from '@/core/ocr/verified-table/verifiedTableTypes';
import type { EngineeringObject } from './projectCodec';

export type MtoGrid = { columns: string[]; rows: MtoCell[][] };
type MtoCell = { native: string; candidate: string };
export type MtoColumns = { tag: number; description: number; quantity: number };
export type MtoRow = {
  rowNumber: number;
  tag: string;
  tagEvidence: 'PDF text' | 'OCR candidate' | 'Unread';
  description: string;
  quantity: string;
  link?: { id: string; kind: 'piping' | 'shapes' };
  status: string;
};

/** Only a regular verified grid is offered as a material table. Row 1 is the header. */
export function buildMtoGrid(table: VerifiedTableDraft, nativeByCell: ReadonlyMap<string,string>): MtoGrid {
  const width=table.rows[0]?.length??0;
  if(width<2 || table.rows.length<2 || table.rows.some(row=>row.length!==width)) {
    throw new Error('A material table needs a complete ruled grid and a header row.');
  }
  const toCell=(cell:VerifiedTableDraft['rows'][number][number]):MtoCell=>({
    native:nativeByCell.get(cell.id)?.trim()??'', candidate:cell.text.trim(),
  });
  return {
    columns:table.rows[0].map((cell,index)=>toCell(cell).native||`Column ${index+1}`),
    rows:table.rows.slice(1).map(row=>row.map(toCell)),
  };
}

export type ReviewedMtoTable={id:string;grid:MtoGrid;warnings:string[]};

/** Existing material field mapping consumes physical owner cells from either
 * recognizer. Only a directly measured, unambiguous native reading can
 * establish a Canvas tag. Raster/fallback readings remain editable candidates.
 * Covered slots stay empty; do not duplicate merged owners into other rows. */
function nativeMtoGrid(block:OcrTableBlock,direct:boolean):ReviewedMtoTable {
  const {data,sources,warnings}=importOcrTable(block);
  const lexical=tableRowsForCsv(data);
  const trusted=direct&&block.source==='native-pdf'&&block.verificationStatus!=='draft'&&block.verificationStatus!=='unverified';
  const physical=data.rows.map((row,r)=>data.columns.map((_,c):MtoCell=>{
    const cell=row.cells[c],value=lexical[r]?.[c]??'';
    if(!cell||cell.mergedInto)return {native:'',candidate:''};
    const source=sources.get(cell.id);
    return trusted&&source?.sourceRunIds?.length?{native:value,candidate:''}:{native:'',candidate:value};
  }));
  const header=physical[0]??[];
  const mergedHeader=data.rows[0]?.cells.some(cell=>cell.mergedInto||(cell.rowSpan??1)>1||(cell.colSpan??1)>1);
  // The existing MTO workflow treats physical row 1 as the heading. Keep
  // remaining physical rows intact, including lower tiers of a merged header.
  const columns=data.columns.map((_,c)=>header[c]?.native||header[c]?.candidate||`Column ${c+1}`);
  return {id:block.id,grid:{columns,rows:physical.slice(1)},warnings:[
    ...(block.readingWarnings??[]),...warnings,
    ...(!trusted?['Table readings are candidates; compare with the source. Candidate tags do not link to Canvas.']:[]),
    ...(mergedHeader?['The first material-table row has merged headings. Review column mapping and select only material data rows.']:[]),
    ...(physical.length<2?['No readable rows below the material table header.']:[]),
  ]};
}

/** Shared consumer adapter for both linked and independent MTO review. No
 * second recognition pass or conversion to a fabricated raster draft. */
export function buildReviewedMtoTables(result:Extract<GuidedRegionOcrResult,{kind:'table'}>,allowCandidateHeaders:boolean):ReviewedMtoTable[] {
  if(result.table){
    const grid=buildMtoGrid(result.table,result.nativeByCell);
    if(allowCandidateHeaders)grid.columns=grid.columns.map((name,index)=>
      name===`Column ${index+1}`?result.table!.rows[0][index]?.text.trim()||name:name);
    return [{id:'raster-table',grid,warnings:[...(result.warnings??[])]}];
  }
  const blocks=result.nativeTables?.length?result.nativeTables:result.nativeTable?[result.nativeTable]:result.recoveredTable?[result.recoveredTable]:[];
  return blocks.map(block=>{
    const table=nativeMtoGrid(block,result.nativeTableDirect===true);
    return {...table,warnings:[...new Set([...(result.warnings??[]),...table.warnings])]};
  });
}

export function suggestedMtoColumns(columns: readonly string[]): MtoColumns {
  const find=(labels:readonly string[])=>{
    const candidates=columns.flatMap((column,index)=>labels.includes(column.toLowerCase().replace(/\s+/g,' ').replace(/\.$/,'').trim())?[index]:[]);
    return candidates.length===1?candidates[0]:-1;
  };
  return {
    tag:find(['tag','item tag','line tag','line no','line number','part tag','mark']),
    description:find(['description','material description','item description']),
    quantity:find(['qty','quantity']),
  };
}

function displayCell(cell?:MtoCell) {
  return cell?.native || (cell?.candidate ? `${cell.candidate} (OCR candidate)` : '');
}

/** All matches come from current-page Canvas objects, never PDF annotations or table text. */
export function reviewMtoRows(grid:MtoGrid, columns:MtoColumns, objects: readonly EngineeringObject[], pageNumber:number):MtoRow[] {
  const groups=new Map<string,NonNullable<MtoRow['link']>[]>();
  for(const object of objects) {
    const tag=object.data.branchName?.trim();
    if(object.pageNumber!==pageNumber||!tag)continue;
    const kind=getCanvasGeometryKind(object);
    if(!kind)continue;
    const group=groups.get(tag)??[];
    group.push({id:object.id,kind});
    groups.set(tag,group);
  }
  const duplicates=new Map<string,number>();
  for(const row of grid.rows) {
    const tag=row[columns.tag]?.native;
    if(tag)duplicates.set(tag,(duplicates.get(tag)??0)+1);
  }
  return grid.rows.flatMap((row,index)=>{
    if(!row.some(cell=>cell.native||cell.candidate))return [];
    const cell=row[columns.tag];
    const native=cell?.native??'';
    const candidate=cell?.candidate??'';
    const matches=groups.get(native)??[];
    const duplicate=(duplicates.get(native)??0)>1;
    const link=native&&!duplicate&&matches.length===1?matches[0]:undefined;
    const status=columns.tag<0?'Choose the tag column'
      :!native?(candidate?'OCR candidate must be verified separately':'No readable tag')
      :duplicate?'Repeated tag in this table'
      :matches.length===0?'No matching Canvas object on this page'
      :matches.length>1?'Multiple matching Canvas objects on this page'
      :`Linked: ${link?.kind==='piping'?'Pipe Run':'CAD Shape'}`;
    return [{
      rowNumber:index+2,tag:native||candidate,tagEvidence:native?'PDF text':candidate?'OCR candidate':'Unread',
      description:displayCell(row[columns.description]),quantity:displayCell(row[columns.quantity]),link,status,
    }];
  });
}

export function checkedMtoGeometry(rows:readonly MtoRow[],checked:readonly number[]) {
  const picked=rows.filter(row=>checked.includes(row.rowNumber));
  const links=picked.flatMap(row=>row.link?[row.link]:[]);
  if(!checked.length || links.length!==checked.length || new Set(links.map(link=>link.kind)).size!==1) return null;
  return {ids:[...new Set(links.map(link=>link.id))],view:links[0].kind};
}

export type EditableMtoField = 'tag' | 'description' | 'quantity' | 'unit';
export const EDITABLE_MTO_FIELDS: readonly EditableMtoField[] = ['tag','description','quantity','unit'];
export type MtoEvidence = 'PDF text' | 'OCR candidate' | 'Unread' | 'Edited';
export type EditableMtoFields = Record<EditableMtoField, {value: string; evidence: MtoEvidence}>;
export type EditableMtoColumns = MtoColumns & {unit: number};

export function suggestedEditableMtoColumns(columns:readonly string[]):EditableMtoColumns {
  const units=columns.flatMap((name,index)=>/^(?:uom|unit(?:\s+of\s+measure(?:ment)?)?)\.?$/i.test(name.trim())?[index]:[]);
  return {...suggestedMtoColumns(columns),unit:units.length===1?units[0]:-1};
}

export function editableMtoFields(grid:MtoGrid,rowNumber:number,columns:EditableMtoColumns,changes?:Partial<Record<EditableMtoField,string>>):EditableMtoFields {
  const row=grid.rows[rowNumber-2];
  return Object.fromEntries(EDITABLE_MTO_FIELDS.map(field=>{
    const cell=row?.[columns[field]], edit=changes?.[field];
    return [field,edit!==undefined?{value:edit,evidence:'Edited'}
      :cell?.native?{value:cell.native,evidence:'PDF text'}
      :cell?.candidate?{value:cell.candidate,evidence:'OCR candidate'}
      :{value:'',evidence:'Unread'}];
  })) as EditableMtoFields;
}

/** A quoted CSV field can still be a spreadsheet formula. Preserve only literal quantities as numeric. */
function quoteMtoCsv(value:string, quantity=false):string {
  const literalNumber=quantity && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value);
  const guarded=!literalNumber&&/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(value)?"'"+value:value;
  return '"'+guarded.replaceAll('"','""')+'"';
}

export function exportMtoCsv(rows: readonly EditableMtoFields[]):string {
  const headings=['Tag','Description','Quantity','Unit','Tag evidence','Description evidence','Quantity evidence','Unit evidence'];
  const records=rows.map(row=>[
    ...EDITABLE_MTO_FIELDS.map(field=>quoteMtoCsv(row[field].value,field==='quantity')),
    ...EDITABLE_MTO_FIELDS.map(field=>quoteMtoCsv(row[field].evidence)),
  ].join(','));
  return [headings.join(','),...records].join('\r\n')+'\r\n';
}
