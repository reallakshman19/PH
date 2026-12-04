import type {CadContent} from '../engineering-canvas/cadContent';
import type {VerifiedTableDraft} from '../ocr/verified-table/verifiedTableTypes';
import type {Component,ComponentKind} from './components';
import type {QuantityItem} from './quantities';
export interface MaterialRow {id:string;item:string;description:string;size:string;code:string;quantity:string;section:string}
export interface MaterialSchedule {id:string;title:string;rows:MaterialRow[]}
const normalized=(s:string)=>s.toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim();
const field=(s:string)=>{
 const t=normalized(s);
 if(/^(PT NO|PART NO|ITEM NO|ITEM NUMBER|MARK|POS|POSITION)$/.test(t))return 'item';
 if(/DESCRIPTION/.test(t))return 'description';
 if(/^(SIZE|SIZE INCH|SIZE MM|NPS|DN)$/.test(t))return 'size';
 if(/^(ITEM CODE|MATERIAL CODE|STOCK CODE|CODE)$/.test(t))return 'code';
 if(/^(QTY|QUANTITY|QTY UNIT)$/.test(t))return 'quantity';
};
/** Interpret existing structured OCR rows. Header names, not fixed column numbers,
 * identify engineering material schedules. Blank codes and unread quantities survive. */
export function parseMaterialRows(id:string,title:string,grid:readonly (readonly string[])[]):MaterialSchedule{
 const rows:MaterialRow[]=[];let columns:Record<string,number>={},section='',serial=0;
 for(let i=0;i<grid.length;i++){
  const row=grid[i].map(v=>v.trim());
  const fields=Object.fromEntries(row.flatMap((v,j)=>{const k=field(v);return k?[[k,j]]:[];}));
  if(fields.description!==undefined&&fields.quantity!==undefined){
   // Some source grids break PT / NO across two rows.
   const next=grid[i+1]??[],combined=Object.fromEntries(row.flatMap((v,j)=>{const k=field(v+' '+(next[j]??''));return k?[[k,j]]:[];}));
   columns={...combined,...fields};continue;
  }
  if(columns.description===undefined||columns.quantity===undefined)continue;
  const value=(k:string)=>row[columns[k]]??'';
  const populated=row.filter(Boolean);
  if(populated.length===1&&!value('item')&&!value('quantity')){section=populated[0];continue;}
  if(!value('description')||!value('item'))continue;
  rows.push({id:JSON.stringify([id,++serial]),item:value('item'),description:value('description'),size:value('size'),code:value('code'),quantity:value('quantity'),section});
 }
 return {id,title,rows};
}
/** Adapter only: reuse existing table cell/native text results, not another recognizer. */
export function scheduleFromGuidedTable(id:string,title:string,table:VerifiedTableDraft,nativeByCell:ReadonlyMap<string,string>){
 return parseMaterialRows(id,title,table.rows.map(row=>row.map(c=>nativeByCell.get(c.id)?.trim()||c.text.trim())));
}
/** Canonical corrected OCR table cells have local rects. Group rows by their top edge
 * and align to the header's x positions, retaining wrapped/merged cell text. */
export function scheduleFromCadTable(table:Extract<CadContent,{kind:'table'}>,id:string,title:string):MaterialSchedule{
 const groups:{y:number;cells:typeof table.cells}[]=[];
 for(const c of [...table.cells].sort((a,b)=>a.rect.y-b.rect.y||a.rect.x-b.rect.x)){
  const row=groups.find(r=>Math.abs(r.y-c.rect.y)<=.5);
  if(row)row.cells.push(c);else groups.push({y:c.rect.y,cells:[c]});
 }
 const header=groups.find(r=>r.cells.some(c=>field(c.text)==='description')&&r.cells.some(c=>field(c.text)==='quantity'));
 if(!header)return {id,title,rows:[]};
 const xs=header.cells.map(c=>c.rect.x).sort((a,b)=>a-b);
 const grid=groups.map(g=>{
  const row=xs.map(()=>'');
  for(const c of g.cells){let index=0;for(let i=1;i<xs.length;i++)if(Math.abs(xs[i]-c.rect.x)<Math.abs(xs[index]-c.rect.x))index=i;row[index]+=(row[index]?' ':'')+c.text;}
  return row;
 });
 return parseMaterialRows(id,title,grid);
}
export function printedQuantity(raw:string):{value:number;unit:'count'|'mm'}|undefined{
 const m=raw.trim().match(/^(\d+(?:\.\d+)?)\s*(mm|cm|m|ea|each|nos?\.?)?$/i);
 if(!m)return;
 const value=Number(m[1]),u=m[2]?.toLowerCase();
 if(!Number.isFinite(value)||value<0)return;
 if(u==='mm'||u==='cm'||u==='m')return {value:value*(u==='m'?1000:u==='cm'?10:1),unit:'mm'};
 return {value,unit:'count'};
}
export function materialKind(description:string):ComponentKind|'gasket'|'bolt'|'instrument'|'other'{
 const d=normalized(description);
 if(/^(PIPE REST|BEARING PLATE|SUPPORT)/.test(d))return 'support';
 if(/\bGASKET\b/.test(d))return 'gasket';
 if(/\b(STUDBOLT|STUD BOLT|BOLT)\b/.test(d))return 'bolt';
 if(/\b(ORIFICE|INSTRUMENT)\b/.test(d))return 'instrument';
 if(/\b(VALVE)\b/.test(d))return 'valve';
 if(/\bREDUCER\b/.test(d))return 'reducer';
 if(/\bELBOW\b/.test(d))return 'elbow';
 if(/\bTEE\b/.test(d))return 'tee';
 if(/\bFLANGE\b/.test(d))return 'flange';
 if(/^PIPE\b/.test(d))return 'pipe';
 return 'other';
}
/** Schedule quantities are independent observations. Links never create components
 * or apportion fabrication stock lengths across NTS drawing segments. */
export function compareSchedule(schedules:readonly MaterialSchedule[],components:readonly Component[],items:readonly QuantityItem[],links:Readonly<Record<string,string>>={}){
 const byComponent=new Map(components.map(c=>[c.id,c])),byQuantity=new Map(items.map(i=>[i.id,i]));
 const assigned=new Map<string,Component[]>();
 for(const [id,row] of Object.entries(links)){const c=byComponent.get(id);if(c){const a=assigned.get(row)??[];a.push(c);assigned.set(row,a);}}
 return schedules.flatMap(s=>s.rows.map(row=>{
  const linked=assigned.get(row.id)??[],kind=materialKind(row.description),printed=printedQuantity(row.quantity);
  const compatible=linked.filter(c=>c.kind===kind);
  const length=compatible.reduce((sum,c)=>sum+(byQuantity.get(c.id)?.lengthMm??0),0);
  const unknownLengths=compatible.filter(c=>byQuantity.get(c.id)?.lengthMm===undefined).length;
  return {...row,schedule:s.title,kind,printed,linkedCount:linked.length,matchingCount:compatible.length,knownInstalledLengthMm:length,unknownLengths,
    countDifference:printed?.unit==='count'?compatible.length-printed.value:undefined,
    suggestedComponentIds:components.filter(c=>c.kind===kind&&!links[c.id]).map(c=>c.id)};
 }));
}
