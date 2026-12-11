import type {PortableTableBlock} from './types';
type Cell=PortableTableBlock['rows'][number]['cells'][number];
/** Keep a measured row minimum, not a fixed height. When a nonspanning cell
 * has complete native font metrics, use a conservative measured line-box
 * allowance and reduce padding only enough to fit. Unknown fonts, complex
 * blocks and cells that need more room retain Word's normal growing layout. */
export function fitSourceTableLineBoxes(cell:Cell,rowHeight:number|undefined):Cell{
 if(!rowHeight||!Number.isFinite(rowHeight)||cell.rowSpan&&cell.rowSpan>1||!cell.children.length||cell.children.some(b=>b.type!=='paragraph'))return cell;
 const paragraphs=cell.children.flatMap(b=>b.type==='paragraph'?[b]:[]);
 // A physically blank source cell has no observed text inset. Removing
 // invented padding prevents default empty Word paragraphs inflating a
 // ruled grid. Keep normal line height so later user typing stays editable.
 if(paragraphs.length===1&&!paragraphs[0].equationText&&paragraphs[0].children.every(r=>r.text==='')){
  return {...cell,style:{...cell.style,padding:0}};
 }
 // Equations and tabs have independent Word layout. Do not apply an ordinary
 // text-line estimate to them or overwrite explicit paragraph spacing.
 if(paragraphs.some(p=>p.equationText||p.children.some(r=>r.text.includes('\t'))))return cell;
 const measures=paragraphs.map(p=>{
  const runs=p.children.filter(r=>r.text.length);
  if(!runs.length||runs.some(r=>!r.style.fontFamily||!Number.isFinite(r.style.fontSize)||r.style.fontSize!<=0||r.style.script))return;
  const font=Math.max(...runs.map(r=>r.style.fontSize!));
  const count=sourceWrappedLineCount(runs,cell.width,cell.style?.padding,p.typography?.left,p.typography?.right);
  if(count===undefined)return;
  return {pitch:p.typography?.linePoints??font*1.15,count};
 });
 if(measures.some(m=>!m))return cell;
 const total=measures.reduce((n,m)=>n+m!.pitch*m!.count,0);
 if(total>rowHeight)return cell;
 const padding=Math.min(cell.style?.padding??0,Math.max(0,(rowHeight-total)/2));
 return {...cell,style:{...cell.style,padding},children:paragraphs.map((p,i)=>({...p,typography:{firstLine:undefined,line:undefined,tabInterval:undefined,tabStops:undefined,left:undefined,right:undefined,...p.typography,before:0,after:0,linePoints: p.typography?.linePoints??measures[i]!.pitch}}))};
}

/** Use available browser font metrics in physical points. If the font is
 * unavailable or the cell geometry is unmeasured, keep the established
 * explicit-line estimate; Word is always allowed to grow the row. */
function sourceWrappedLineCount(runs:Extract<Cell['children'][number],{type:'paragraph'}>['children'],width:number|undefined,padding:number|undefined,left:number|undefined,right:number|undefined):number|undefined{
 const explicit=Math.max(1,runs.map(r=>r.text).join('').split('\n').length);
 if(!width||!Number.isFinite(width)||typeof document==='undefined'||!document.fonts)return explicit;
 const available=width-2*(padding??0)-(left??0)-(right??0);
 if(available<=0)return undefined;
 let context:CanvasRenderingContext2D|null;
 try{context=document.createElement('canvas').getContext('2d');}catch{return explicit;}
 if(!context)return explicit;
 let count=1,used=0;
 for(const run of runs){
  const s=run.style;
  const font=(s.italic?'italic ':'')+(s.bold?'bold ':'')+s.fontSize+'pt '+JSON.stringify(s.fontFamily);
  if(!document.fonts.check(font,run.text))return explicit;
  context.font=font;
  for(const token of run.text.split(/(\n|[^\S\n]+)/u)){
   if(!token)continue;
   if(token==='\n'){count++;used=0;continue;}
   const measured=context.measureText(token).width*72/96+(s.letterSpacing??0)*Math.max(0,[...token].length-1);
   if(!Number.isFinite(measured))return undefined;
   if(measured>available)return undefined; // no assumed break inside engineering identifiers
   if(used+measured>available){count++;used=0;}
   used+=measured;
  }
 }
 return count;
}
