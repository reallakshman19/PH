import type {PortableTableBlock,PortableTableCellStyle,PortableParagraphBlock,PortableHeadingBlock,PortableInlineText,PortableExportBlock,PortableTextStyle} from './types';
import {ptToHalfPoints} from './docxUnits';
import {lookupBundledFamily,metricCompatibleBundledFamily,bundledFontStyle} from '../../../pdf-fonts/fontCatalogMetadata';
import {listLocalFonts,matchingLocalMeasurementFont,parseImportedFont,type ImportedFontRecord} from '../../../pdf-fonts/localFontLibrary';
type Cell=PortableTableBlock['rows'][number]['cells'][number];
type SourceFontFamilies=ReadonlyMap<string,string>;
let sourceFontMeasurementScope=0;
const fontKey=(s:PortableTextStyle)=>JSON.stringify([s.fontFamily,!!s.bold,!!s.italic]);
const faceName=(s:PortableTextStyle)=>s.fontFamily?.split(',')[0].replace(/["']/g,'').trim();
const fontPrefix=(s:PortableTextStyle)=>(s.italic?'italic ':'')+(s.bold?'bold ':'');
const fontFamilies=(s:PortableTextStyle,loaded?:SourceFontFamilies)=>loaded?.get(fontKey(s))??JSON.stringify(s.fontFamily);
/** Load only the existing, registered exact/metric-compatible face styles
 * needed by this export. Browser FontFaceSet.check alone does not prove a
 * web font is loaded. Keep the requested family first, do not rewrite DOCX
 * names or alter the user's substitution preference. Missing faces retain
 * the established measurement path. A map is scoped to this export. */
export async function prepareSourceLayoutFonts(blocks:readonly PortableExportBlock[]):Promise<{families:SourceFontFamilies;release:()=>void;warnings:string[]}>{
 const result=new Map<string,string>();
 const registered:FontFace[]=[];
 const warnings:string[]=[];
 const report=(message:string)=>{if(!warnings.includes(message))warnings.push(message);};
 const fonts=typeof document==='undefined'?undefined:document.fonts;
 const release=()=>{for(const face of registered.splice(0))fonts?.delete(face);};
 if(!fonts?.load)return {families:result,release,warnings};
 const styles=new Map<string,PortableTextStyle>();
 const visit=(block:PortableExportBlock)=>{
  if(block.type==='paragraph'||block.type==='heading')for(const r of block.children){if(r.style.fontFamily)styles.set(fontKey(r.style),r.style);}
  else if(block.type==='table')for(const row of block.rows)for(const cell of row.cells)for(const child of cell.children)visit(child);
 };
 blocks.forEach(visit);
 // The existing local library is user-authorized and stays in IndexedDB.
 // Exact matching local faces are measured under private, export-scoped
 // aliases. No font bytes or aliases enter the generated Word package.
 let records:ImportedFontRecord[]=[];
 if(styles.size&&typeof FontFace!=='undefined')try{records=await listLocalFonts();}catch(error){report('Local font library could not be read for Word measurement: '+String(error));}
 const scope=++sourceFontMeasurementScope;
 const loadedLocal=new Map<string,Promise<string|undefined>>();
 const loadLocal=(record:ImportedFontRecord,s:PortableTextStyle)=>{
  const previous=loadedLocal.get(record.id);if(previous)return previous;
  const pending=(async()=>{
   try{
    const actual=await parseImportedFont(record.bytes);
    if(actual.family!==record.family||actual.face!==record.face||actual.style!==record.style||actual.info.embeddingFlags!==record.embeddingFlags){report('Local font metadata changed for '+record.face+'; using existing measurement fallback.');return;}
    const alias='DocPlaneLocal-'+scope+'-'+record.id;
    const face=await new FontFace(alias,Uint8Array.from(record.bytes),{weight:s.bold?'700':'400',style:s.italic?'italic':'normal'}).load();
    fonts.add(face);registered.push(face);return alias;
   }catch(error){report('Local font '+record.face+' could not be registered for Word measurement: '+String(error));return undefined;}
  })();
  loadedLocal.set(record.id,pending);return pending;
 };
 await Promise.all([...styles].map(async([key,s])=>{
  const name=faceName(s),family=lookupBundledFamily(name)??metricCompatibleBundledFamily(name);
  const style=bundledFontStyle(!!s.bold,!!s.italic);
  if(!name)return;
  const local=matchingLocalMeasurementFont(records,name,style);
  const alias=local?await loadLocal(local,s):undefined;
  if(alias){result.set(key,[alias,name].map(n=>JSON.stringify(n)).join(', '));return;}
  if(!family?.nativeRecovery||!family.styles.includes(style)||family.styles.length!==4)return;
  const css=family.origin==='plex'?'PDF Hub '+family.label:family.label;
  try{
   const faces=await fonts.load(fontPrefix(s)+'12pt '+JSON.stringify(css),'A');
   if(!faces.some(face=>face.status==='loaded'))return;
   result.set(key,[...new Set([name,css])].map(n=>JSON.stringify(n)).join(', '));
  }catch{/* Existing layout remains available when optional fonts cannot load. */}
 }));
 return {families:result,release,warnings};
}
/** Keep a measured row minimum, not a fixed height. When a nonspanning cell
 * has complete native font metrics, use a conservative measured line-box
 * allowance and reduce padding only enough to fit. Unknown fonts, complex
 * blocks and cells that need more room retain Word's normal growing layout. */
export function fitSourceTableLineBoxes(cell:Cell,rowHeight:number|undefined,loaded?:SourceFontFamilies):Cell{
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
  const measured=sourceWrappedLineMetrics(runs,cell.width,cell.style?.padding,p.typography?.left,p.typography?.right,cell.style?.sourceInsets,loaded);
  if(!measured)return;
  const pitch=p.typography?.linePoints??font*1.15;
  // Preserve measured source pitch unless observed ink cannot fit in it.
  if(measured.inkHeight>pitch)return;
  return {pitch,count:measured.count};
 });
 if(measures.some(m=>!m))return cell;
 const total=measures.reduce((n,m)=>n+m!.pitch*m!.count,0);
 const fitted=fitSourceVerticalInsets(total,rowHeight,cell.style);
 if(!fitted)return cell;
 return {...cell,style:{...cell.style,...fitted},children:paragraphs.map((p,i)=>({...p,sourceLineMinimum:true,typography:{firstLine:undefined,line:undefined,tabInterval:undefined,tabStops:undefined,left:undefined,right:undefined,...p.typography,before:0,after:0,linePoints: p.typography?.linePoints??measures[i]!.pitch}}))};
}

/** Use available browser font metrics in physical points. If the font is
 * unavailable or the cell geometry is unmeasured, keep the established
 * explicit-line estimate; Word is always allowed to grow the row. */
/** Preserve horizontal inset geometry; reduce only unmeasured vertical clearance.
 * Measured vertical sides are never shrunk to force a row to fit. */
export function fitSourceVerticalInsets(textHeight:number,rowHeight:number,style:PortableTableCellStyle|undefined):Pick<PortableTableCellStyle,'sourceInsets'>|undefined {
 if(!Number.isFinite(textHeight)||textHeight<0||!Number.isFinite(rowHeight)||rowHeight<=0)return;
 const insets=style?.sourceInsets??{},valid=(v:number|undefined)=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
 const fixed=(valid(insets.top)?insets.top!:0)+(valid(insets.bottom)?insets.bottom!:0);
 if(textHeight+fixed>rowHeight)return;
 const count=Number(!valid(insets.top))+Number(!valid(insets.bottom));
 // Match the existing Word renderer's padding fallback for unknown sides.
 const padding=valid(style?.padding)?style!.padding!:6;
 const available=count?Math.min(padding,(rowHeight-textHeight-fixed)/count):0;
 return {sourceInsets:{...insets,top:valid(insets.top)?insets.top:available,bottom:valid(insets.bottom)?insets.bottom:available}};
}
type Run=Extract<Cell['children'][number],{type:'paragraph'}>['children'][number];
type LineMetrics={count:number;inkHeight:number};
/** Identical side fallbacks to renderTableBlock's actual Word cell margins. */
export function sourceCellTextWidth(width:number,padding:number|undefined,left:number|undefined,right:number|undefined,insets:PortableTableCellStyle['sourceInsets']):number{
 const valid=(n:number|undefined):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=0;
 const fallback=valid(padding)?padding:6;
 return width-(valid(insets?.left)?insets.left:fallback)-(valid(insets?.right)?insets.right:fallback)-(left??0)-(right??0);
}
let measurementCanvas:HTMLCanvasElement|undefined;
let offscreenContext:OffscreenCanvasRenderingContext2D|null|undefined;
/** Reuse the established canvas font measurement for prose and tables. */
function sourceMeasureContext(){
 try{
  if(typeof document!=='undefined'&&document.fonts){
   if(!measurementCanvas||measurementCanvas.ownerDocument!==document)measurementCanvas=document.createElement('canvas');
   return measurementCanvas.getContext('2d');
  }
  if(typeof OffscreenCanvas!=='undefined')return offscreenContext??=new OffscreenCanvas(1,1).getContext('2d');
 }catch{return null;}
 return null;
}
/** Count legal whitespace boundaries across style runs; never invent a
 * break inside an engineering identifier split into differently styled runs. */
function sourceWrappedLineMetrics(runs:Run[],width:number|undefined,padding:number|undefined,left:number|undefined,right:number|undefined,insets:PortableTableCellStyle['sourceInsets'],loaded?:SourceFontFamilies):LineMetrics|undefined{
 const explicit={count:Math.max(1,runs.map(r=>r.text).join('').split('\n').length),inkHeight:0};
 if(!width||!Number.isFinite(width)||typeof document==='undefined'||!document.fonts)return explicit;
 const available=sourceCellTextWidth(width,padding,left,right,insets);
 if(available<=0)return undefined;
 const context=sourceMeasureContext();
 if(!context)return explicit;
 let count=1,used=0,pendingSpace=0,word=0,ascent=0,descent=0;
 const flushWord=()=>{
  if(!word)return true;
  if(word>available)return false;
  if(used&&used+pendingSpace+word>available){count++;used=0;}
  used+=word+(used?pendingSpace:0);pendingSpace=0;word=0;return true;
 };
 for(const run of runs){
  const s=run.style;
  const font=fontPrefix(s)+ptToHalfPoints(s.fontSize!)/2+'pt '+fontFamilies(s,loaded);
  if(!document.fonts.check(font,run.text))return explicit;
  context.font=font;
  for(const token of run.text.split(/(\n|[^\S\n]+)/u)){
   if(!token)continue;
   if(token==='\n'){if(!flushWord())return;count++;used=0;pendingSpace=0;continue;}
   const m=context.measureText(token),scale=72/96;
   const advance=m.width*scale+(s.letterSpacing??0)*Math.max(0,[...token].length-1);
   if(!Number.isFinite(advance)||advance<0)return undefined;
   if(/^\s+$/u.test(token)){if(!flushWord())return;pendingSpace+=advance;continue;}
   word+=advance;
   if(Number.isFinite(m.actualBoundingBoxAscent))ascent=Math.max(ascent,m.actualBoundingBoxAscent*scale);
   if(Number.isFinite(m.actualBoundingBoxDescent))descent=Math.max(descent,m.actualBoundingBoxDescent*scale);
  }
 }
 if(!flushWord())return;
 return {count,inkHeight:ascent+descent};
}

/** Keep physical source whitespace advances in the existing Word run-spacing
 * contract. Do not change text, font sizes or natural-flow paragraphs. */
export function fitSourceParagraphAdvances(block:PortableParagraphBlock|PortableHeadingBlock, measurements:readonly {text:string;width:number}[]|undefined, available:number,loaded?:SourceFontFamilies):PortableInlineText[]{
 const original=block.children;
 if(!Number.isFinite(available)||available<=0||block.type!=='paragraph'||!measurements?.length||measurements.some(l=>l.text.includes('\n'))||block.direction==='rtl'||(block.alignment&&block.alignment!=='left')||
  original.some(r=>r.href||r.style.script||r.style.letterSpacing!==undefined||/[\t\p{Script=Arabic}\p{Script=Hebrew}]/u.test(r.text)))return original;
 const text=original.map(r=>r.text).join('');
 if(text!==measurements.map(l=>l.text).join('\n'))return original;
 // Use the host's real font metrics and the same half-point rounding as Word.
 // If a face or metric is unavailable, preserve the ordinary editable text.
 const ctx=sourceMeasureContext();
 if(!ctx)return original;
 const lines:PortableInlineText[][]=[[]],breaks:PortableInlineText[]=[];
 for(const run of original){
  const parts=run.text.split('\n');
  for(let i=0;i<parts.length;i++){
   if(i){breaks.push({...run,text:'\n'});lines.push([]);}
   if(parts[i])lines.at(-1)!.push({...run,text:parts[i]});
  }
 }
 let changed=false;
 const fitted=lines.flatMap((runs,index)=>{
  const before=index?[breaks[index-1]]:[];
  const measured=measurements[index].width;
  const count=runs.reduce((n,r)=>n+(r.text.match(/ /g)?.length??0),0);
  if(!count||!Number.isFinite(measured)||measured<=0||measured>available||runs.some(r=>!r.style.fontFamily||!r.style.fontSize||!Number.isFinite(r.style.fontSize)||r.style.fontSize<=0||/[^\S ]/u.test(r.text)))return [...before,...runs];
  let natural=0;
  for(const run of runs){
   const s=run.style,font=fontPrefix(s)+ptToHalfPoints(s.fontSize!)/2+'pt '+fontFamilies(s,loaded);
   if(typeof document!=='undefined'&&document.fonts&&!document.fonts.check(font,run.text))return [...before,...runs];
   ctx!.font=font;natural+=ctx!.measureText(run.text).width*72/96;
  }
  const gap=sourceSpaceAdvance(measured,natural,count);
  if(gap===undefined)return [...before,...runs];
  changed=true;
  return [...before,...runs.flatMap(run=>run.text.split(/( +)/u).filter(Boolean).map(text=>({ ...run,text,style:/^ +$/u.test(text)?{...run.style,letterSpacing:gap}:run.style})))];
 });
 return changed?fitted:original;
}

/** Quantize the positive observed excess to Word's existing twip resolution. */
export function sourceSpaceAdvance(measured:number,natural:number,count:number):number|undefined{
 if(!Number.isFinite(measured)||!Number.isFinite(natural)||natural<=0||!Number.isSafeInteger(count)||count<=0)return;
 const gap=Math.floor((measured-natural)*20/count)/20;
 return Number.isFinite(gap)&&gap>0?gap:undefined;
}
