import { ContentBlocks, TableData, RichStyles } from './WorkflowContentFields';
import { useState, type ReactElement } from 'react';
import { ANNOTATION_TYPES, type AnnotationType } from '@/core/annotations/annotationTypes';
import { APPEARANCE_FIELDS, getTransferableAppearanceFields, type AppearanceField } from '@/core/annotations/appearanceCapabilities';
import { readAppearanceRule, parseReplacement, type AppearanceReplacementRule } from '@/core/annotations/appearanceQueries';
import type { MacroFieldSchema } from '@/core/macro/schema/opSchema';
import { WorkflowGrid } from './WorkflowGrid';

const cellClass = 'w-full min-w-[5rem] rounded border border-slate-300 dark:border-slate-600 bg-transparent px-1 py-1';
const human = (value: string) => value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/-/g,' ').replace(/^./, char => char.toUpperCase());
const options: Partial<Record<AppearanceField, string[]>> = {
  borderStyle: ['solid','dashed','dotted','none'], fontWeight:['normal','bold'], fontStyle:['normal','italic'],
  textAlign:['left','center','right'], lineStartCap:['none','arrow','circle','square'], lineEndCap:['none','arrow','circle','square'],
  arrowHead:['open','filled','circle','square','slash','diamond','none'],
};
const colors = new Set<AppearanceField>(['backgroundColor','borderColor','textColor']);
function initialValue(field: AppearanceField) {
  if (colors.has(field)) return '#000000';
  if (field === 'fontFamily') return 'Helvetica';
  if (field === 'fontSize') return '12';
  return options[field]?.[0] ?? '1';
}
function PropertyValue({ field, value, label, change }: {field: AppearanceField; value:string; label:string; change:(v:string)=>void}) {
  const choices = options[field];
  const valid = parseReplacement(field,value) !== undefined;
  return <div>
    {choices ? <select className={cellClass} aria-label={label} value={value} onChange={e=>change(e.currentTarget.value)}>
      {!choices.includes(value) && <option value={value}>{value || 'Choose value'}</option>}
      {choices.map(v=><option key={v} value={v}>{human(v)}</option>)}
    </select> : <div className="flex gap-1">
      {colors.has(field) && <input type="color" aria-label={label+' color picker'} value={/^#[a-f0-9]{6}$/i.test(value)?value:'#000000'} onChange={e=>change(e.currentTarget.value)}/>}
      <input className={cellClass} aria-label={label} value={value} onChange={e=>change(e.currentTarget.value)}/>
    </div>}
    {!valid && <span className="text-amber-700">Check value</span>}
  </div>;
}
function AppearanceRules({value,onChange}: FieldProps) {
  const rows = Array.isArray(value) ? value as AppearanceReplacementRule[] : [];
  const patch = (index:number, update:Partial<AppearanceReplacementRule>) => onChange(rows.map((row,i)=>i===index?{...row,...update}:row));
  return <WorkflowGrid label="Appearance replacement rules" rows={rows} onRemove={i=>onChange(rows.filter((_,index)=>index!==i))}
    onAdd={()=>onChange([...rows,{field:'borderColor',find:'#ff0000',replace:'#0000ff'}])} addLabel="Add rule" columns={[
      {key:'type',label:'Object',render:(row,i)=><select className={cellClass} aria-label={'Object type '+(i+1)} value={row.type??''} onChange={e=>patch(i,{type:(e.currentTarget.value||undefined) as AnnotationType|undefined})}><option value="">All annotations</option>{ANNOTATION_TYPES.map(type=><option key={type} value={type}>{human(type)}</option>)}</select>},
      {key:'field',label:'Property',render:(row,i)=>{
        const fields=row.type?getTransferableAppearanceFields(row.type):APPEARANCE_FIELDS;
        return <select className={cellClass} aria-label={'Property '+(i+1)} value={row.field} onChange={e=>{const field=e.currentTarget.value as AppearanceField;patch(i,{field,find:initialValue(field),replace:initialValue(field)})}}>
          {!fields.includes(row.field)&&<option value={row.field}>{human(row.field)} (check object)</option>}
          {fields.map(field=><option key={field} value={field}>{human(field)}</option>)}
        </select>;
      }},
      {key:'find',label:'Find',render:(row,i)=><PropertyValue field={row.field} value={row.find} label={'Find '+(i+1)} change={find=>patch(i,{find})}/>},
      {key:'replace',label:'Replace',render:(row,i)=><PropertyValue field={row.field} value={row.replace} label={'Replace '+(i+1)} change={replace=>patch(i,{replace})}/>},
      {key:'status',label:'Status',render:row=>readAppearanceRule(row)?'Ready':'Check rule'},
    ]}/>;
}
interface FieldProps { value:unknown; onChange:(value:unknown)=>void }
function Variables({value,onChange}:FieldProps) {
  const rows = Object.entries(value && typeof value==='object' && !Array.isArray(value)?value as Record<string,string>:{});
  // Rename is committed on blur so typing a name doesn't remount its input.
  const update = (index:number,key:string,val:string) => {
    if (!key.trim() || rows.some(([name],i)=>i!==index&&name===key)) return;
    onChange(Object.fromEntries(rows.map((row,i)=>i===index?[key,val]:row)));
  };
  return <WorkflowGrid label="Template variables" rows={rows} onRemove={i=>onChange(Object.fromEntries(rows.filter((_,index)=>index!==i)))}
    onAdd={()=>{let index=rows.length+1;while(rows.some(([key])=>key==='variable'+index))index++;onChange(Object.fromEntries([...rows,['variable'+index,'']]))}}
    addLabel="Add variable" columns={[
      {key:'name',label:'Name',render:([name,val],i)=><VariableName key={name} name={name} label={'Variable name '+(i+1)} onCommit={next=>update(i,next,val)}/>},
      {key:'value',label:'Value',render:([name,val],i)=><input className={cellClass} aria-label={'Variable value '+(i+1)} value={String(val)} onChange={e=>update(i,name,e.currentTarget.value)}/>},
    ]}/>;
}
function VariableName({name,label,onCommit}:{name:string;label:string;onCommit:(next:string)=>void}) {
  const [draft,setDraft]=useState(name);
  return <input className={cellClass} aria-label={label} value={draft} onChange={e=>setDraft(e.currentTarget.value)} onBlur={()=>{onCommit(draft);setDraft(name)}} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}/>;
}
export function renderStructuredField(field:MacroFieldSchema,props:FieldProps):ReactElement|null{
  switch(field.kind){
    case 'appearance-rules':return <AppearanceRules {...props}/>;
    case 'variable-table':return <Variables {...props}/>;
    case 'content-blocks':return <ContentBlocks {...props}/>;
    case 'table-data':return <TableData {...props}/>;
    case 'rich-styles':return <RichStyles {...props}/>;
    default:return null;
  }
}
