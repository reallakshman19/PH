import { useState } from 'react';
import type { ContentBlock } from '@/core/macro/layout/LayoutEngine';
import type { CalloutTableData, CalloutStyles } from '@/core/callout/types';
import { parseDelimited } from '../../../../packages/table-pro/src/formats.js';
import { WorkflowGrid } from './WorkflowGrid';

interface Props { value:unknown; onChange:(value:unknown)=>void }
const cls='w-full min-w-[4rem] border rounded px-1 py-1 bg-transparent';
const kinds:ContentBlock['type'][]=['heading','paragraph','text','list','table','separator','spacer','signatureLine'];
const label=(kind:string)=>kind.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/^./,v=>v.toUpperCase());
function newBlock(type:ContentBlock['type']):ContentBlock {
  switch(type){
    case 'table':return {type,rows:[['Item','Status'],['','']]};
    case 'list':return {type,items:[''],ordered:false};
    case 'spacer':return {type,height:12};
    case 'separator':return {type,thickness:1};
    case 'signatureLine':return {type,label:'Signature',width:150};
    default:return {type,text:''};
  }
}
function Numeric({name,value,change}:{name:string;value?:number;change:(value:number|undefined)=>void}){
  return <label className="text-xs block">{name}<input className={cls} type="number" min={0} value={value??''} onChange={e=>change(e.currentTarget.value===''?undefined:Number(e.currentTarget.value))}/></label>;
}
function Color({name,value,change}:{name:string;value?:string;change:(value:string)=>void}){
  return <label className="text-xs block">{name}<span className="flex gap-1"><input type="color" value={value&&/^#[a-f0-9]{6}$/i.test(value)?value:'#000000'} onChange={e=>change(e.currentTarget.value)}/><input className={cls} value={value??''} onChange={e=>change(e.currentTarget.value)}/></span></label>;
}
function Matrix({rows,onChange}:{rows:string[][];onChange:(rows:string[][])=>void}){
  const width=Math.max(1,...rows.map(row=>row.length));
  const [message,setMessage]=useState('');
  function paste(text:string,delimiter:string){try{onChange(parseDelimited(text.replace(/^\uFEFF/,''),delimiter));setMessage('');}catch(error){setMessage(String(error));}}
  return <div className="space-y-2">
    <label className="text-xs">Import CSV / TSV<input type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" onChange={e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value='';if(f)void f.text().then(text=>paste(text,f.name.toLowerCase().endsWith('.tsv')?'\t':',')).catch(error=>setMessage(String(error)));}}/></label>
    <label className="text-xs block">Paste spreadsheet cells<textarea className={cls} rows={2} placeholder="Paste copied Excel cells here" onPaste={e=>{const text=e.clipboardData.getData('text/plain');if(text){e.preventDefault();paste(text,text.includes('\t')?'\t':',');}}}/></label>
    <WorkflowGrid label="Table cells" rows={rows} columns={Array.from({length:width},(_,col)=>({key:String(col),label:'Column '+(col+1),render:(row:string[],r:number)=><input className={cls} aria-label={'Cell '+(r+1)+','+(col+1)} value={row[col]??''} onChange={e=>onChange(rows.map((cells,i)=>i===r?Array.from({length:width},(_,c)=>c===col?e.currentTarget.value:cells[c]??''):cells))}/> }))}
      onAdd={()=>onChange([...rows,Array.from({length:width},()=>'')])} onRemove={r=>onChange(rows.filter((_,i)=>i!==r))}/>
    <button type="button" className="macro-builder-btn" onClick={()=>onChange((rows.length?rows:[[]]).map(row=>Array.from({length:width+1},(_,i)=>row[i]??'')))}>Add column</button>
    <button type="button" className="macro-builder-btn" disabled={width<=1} onClick={()=>onChange(rows.map(row=>row.slice(0,width-1)))}>Remove last column</button>
    {message&&<p role="status" className="text-xs text-amber-700">{message}</p>}
  </div>;
}
function BlockDetails({block,update}:{block:ContentBlock;update:(next:ContentBlock)=>void}){
  switch(block.type){
    case 'table':return <><Matrix rows={block.rows} onChange={rows=>update({...block,rows})}/><Numeric name="Font size" value={block.fontSize} change={fontSize=>update({...block,fontSize})}/></>;
    case 'list':return <><textarea className={cls} rows={3} aria-label="List items (one per line)" value={block.items.join('\n')} onChange={e=>update({...block,items:e.currentTarget.value.split('\n')})}/><label><input type="checkbox" checked={!!block.ordered} onChange={e=>update({...block,ordered:e.currentTarget.checked})}/> Numbered list</label><Numeric name="Font size" value={block.fontSize} change={fontSize=>update({...block,fontSize})}/><Color name="Color" value={block.color} change={color=>update({...block,color})}/><Numeric name="Indent" value={block.indent} change={indent=>update({...block,indent})}/></>;
    case 'spacer':return <Numeric name="Height (pt)" value={block.height} change={height=>update({...block,height:height??0})}/>;
    case 'separator':return <><Color name="Line color" value={block.color} change={color=>update({...block,color})}/><Numeric name="Thickness" value={block.thickness} change={thickness=>update({...block,thickness})}/><Numeric name="Margin above" value={block.marginTop} change={marginTop=>update({...block,marginTop})}/><Numeric name="Margin below" value={block.marginBottom} change={marginBottom=>update({...block,marginBottom})}/></>;
    case 'signatureLine':return <><input className={cls} aria-label="Signature label" value={block.label??''} onChange={e=>update({...block,label:e.currentTarget.value})}/><Numeric name="Width" value={block.width} change={width=>update({...block,width})}/><Color name="Line color" value={block.color} change={color=>update({...block,color})}/><Numeric name="Margin above" value={block.marginTop} change={marginTop=>update({...block,marginTop})}/></>;
    default:return <><textarea className={cls} aria-label="Block text" value={block.text} onChange={e=>update({...block,text:e.currentTarget.value})}/><Numeric name="Font size" value={block.fontSize} change={fontSize=>update({...block,fontSize})}/><Color name="Text color" value={block.color} change={color=>update({...block,color})}/><select aria-label="Alignment" value={block.align??'left'} onChange={e=>update({...block,align:e.currentTarget.value as 'left'|'center'|'right'})}>{['left','center','right'].map(v=><option key={v}>{v}</option>)}</select></>;
  }
}
export function ContentBlocks({value,onChange}:Props){
  const rows=Array.isArray(value)?value as ContentBlock[]:[];
  const replace=(i:number,next:ContentBlock)=>onChange(rows.map((row,index)=>index===i?next:row));
  function move(i:number,d:number){const next=[...rows];[next[i],next[i+d]]=[next[i+d],next[i]];onChange(next);}
  return <WorkflowGrid label="Content blocks" rows={rows} addLabel="Add content block" onAdd={()=>onChange([...rows,newBlock('paragraph')])} onRemove={i=>onChange(rows.filter((_,index)=>i!==index))}
    columns={[{key:'type',label:'Block type',render:(block,i)=><><select aria-label={'Block type '+(i+1)} value={block.type} onChange={e=>replace(i,newBlock(e.currentTarget.value as ContentBlock['type']))}>{kinds.map(k=><option key={k} value={k}>{label(k)}</option>)}</select><div><button type="button" disabled={i===0} onClick={()=>move(i,-1)}>↑</button><button type="button" disabled={i===rows.length-1} onClick={()=>move(i,1)}>↓</button></div></>},
      {key:'content',label:'Content and properties',render:(block,i)=><BlockDetails block={block} update={next=>replace(i,next)}/>} ]}/>;
}
export function TableData({value,onChange}:Props){
  const data=value as CalloutTableData|undefined;
  const table:CalloutTableData=data&&Array.isArray(data.rows)&&Array.isArray(data.columns)?data:{rows:[],columns:[],style:{}};
  const rows=table.rows.map(row=>row.cells.map(cell=>cell.text));
  const style=table.style??{};
  function updateRows(next:string[][]){
    const count=Math.max(1,...next.map(row=>row.length));
    onChange({...table,columns:Array.from({length:count},(_,i)=>table.columns[i]??{id:crypto.randomUUID(),label:'Column '+(i+1)}),
      rows:next.map((row,r)=>({...table.rows[r],id:table.rows[r]?.id??crypto.randomUUID(),cells:Array.from({length:count},(_,c)=>({...table.rows[r]?.cells[c],id:table.rows[r]?.cells[c]?.id??crypto.randomUUID(),text:row[c]??''}))}))});
  }
  return <div className="space-y-2"><Matrix rows={rows} onChange={updateRows}/>
    <p className="text-xs">First row is the header. CSV and Excel clipboard imports replace the displayed cell matrix.</p>
    <div className="grid grid-cols-2 gap-2">
      <Numeric name="Table font size (pt)" value={style.fontSize} change={fontSize=>onChange({...table,style:{...style,fontSize}})}/>
      <Numeric name="Cell padding (pt)" value={style.cellPadding} change={cellPadding=>onChange({...table,style:{...style,cellPadding}})}/>
      <Numeric name="Border width (pt)" value={style.borderWidth} change={borderWidth=>onChange({...table,style:{...style,borderWidth}})}/>
      <Color name="Border color" value={style.borderColor} change={borderColor=>onChange({...table,style:{...style,borderColor}})}/>
      <Color name="Header fill" value={style.headerBg} change={headerBg=>onChange({...table,style:{...style,headerBg}})}/>
    </div>
  </div>;
}
export function RichStyles({value,onChange}:Props){
  const styles=(value??{}) as CalloutStyles;
  const patch=(next:Partial<CalloutStyles>)=>onChange({...styles,...next});
  return <div className="grid grid-cols-2 gap-2">
    {(['fontSize','padding','lineHeight','opacity','borderWidth'] as const).map(key=><Numeric key={key} name={label(key)} value={styles[key]} change={v=>patch({[key]:v})}/>)}
    {(['color','backgroundColor','borderColor'] as const).map(key=><Color key={key} name={label(key)} value={styles[key]} change={v=>patch({[key]:v})}/>)}
    <label className="text-xs">Font family<input className={cls} value={styles.fontFamily??''} onChange={e=>patch({fontFamily:e.currentTarget.value})}/></label>
    <label className="text-xs">Alignment<select value={styles.textAlign??'left'} onChange={e=>patch({textAlign:e.currentTarget.value as CalloutStyles['textAlign']})}>{['left','center','right','justify'].map(v=><option key={v}>{v}</option>)}</select></label>
  </div>;
}
