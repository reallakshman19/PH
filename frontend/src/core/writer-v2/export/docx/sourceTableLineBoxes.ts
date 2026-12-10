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
 const measures=paragraphs.map(p=>{
  const runs=p.children.filter(r=>r.text.length);
  if(!runs.length||runs.some(r=>!r.style.fontFamily||!Number.isFinite(r.style.fontSize)||r.style.fontSize!<=0||r.style.script))return;
  const font=Math.max(...runs.map(r=>r.style.fontSize!));
  const count=Math.max(1,runs.map(r=>r.text).join('').split('\n').length);
  return {pitch:font*1.15,count};
 });
 if(measures.some(m=>!m))return cell;
 const total=measures.reduce((n,m)=>n+m!.pitch*m!.count,0);
 if(total>rowHeight)return cell;
 const padding=Math.min(cell.style?.padding??0,Math.max(0,(rowHeight-total)/2));
 return {...cell,style:{...cell.style,padding},children:paragraphs.map((p,i)=>({...p,typography:{firstLine:undefined,line:undefined,tabInterval:undefined,tabStops:undefined,left:undefined,right:undefined,...p.typography,before:0,after:0,linePoints: p.typography?.linePoints??measures[i]!.pitch}}))};
}
