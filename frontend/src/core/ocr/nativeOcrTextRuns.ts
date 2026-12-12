import type { NativeOcrTextRun,OcrBaseBlock,OcrBlockType } from './types';
/** Source text is authoritative; only valid measured font sizes are serialized. */
export function compactNativeTextRuns(runs:readonly NativeOcrTextRun[]):NativeOcrTextRun[]{
 const out:NativeOcrTextRun[]=[];
 for(const run of runs){
  if(!run.text)continue;
  const size=run.fontSizePt;
  const fontSizePt=typeof size==='number'&&Number.isFinite(size)&&size>=1&&size<=144?size:undefined;
  const fontFamily=typeof run.fontFamily==='string'&&/^[\p{L}\p{N} ._-]{1,100}$/u.test(run.fontFamily)?run.fontFamily:undefined;
  const bold=typeof run.bold==='boolean'?run.bold:undefined,italic=typeof run.italic==='boolean'?run.italic:undefined;
  const last=out.at(-1);
  if(last&&last.fontSizePt===fontSizePt&&last.fontFamily===fontFamily&&last.bold===bold&&last.italic===italic)last.text+=run.text;
  else out.push({text:run.text,...(fontSizePt!==undefined?{fontSizePt}:{}),...(fontFamily?{fontFamily}:{}),...(bold!==undefined?{bold}:{}),...(italic!==undefined?{italic}:{})});
 }
 return out;
}
/** Preserve unaffected prefix/suffix runs for text corrections. New text
 * inherits adjacent measured size, not a guessed source font or geometry. */
export function editNativeTextRuns(original:string,runs:readonly NativeOcrTextRun[]|undefined,text:string):NativeOcrTextRun[]|undefined{
 if(!runs?.length||runs.map(r=>r.text).join('')!==original)return undefined;
 let start=0,end=0;
 while(start<original.length&&start<text.length&&original[start]===text[start])start++;
 while(end<original.length-start&&end<text.length-start&&original[original.length-1-end]===text[text.length-1-end])end++;
 function slice(a:number,b:number){
  let offset=0;const result:NativeOcrTextRun[]=[];
  for(const run of runs!){
   const from=Math.max(0,a-offset),to=Math.min(run.text.length,b-offset);
   if(to>from)result.push({...run,text:run.text.slice(from,to)});
   offset+=run.text.length;
  }
  return result;
 }
 // A replacement inherits the first affected source run. A pure insertion
 // inherits its preceding run (or the following run at the start of text).
 const replaced=start<original.length-end;
 const adjacent=(replaced?slice(start,start+1)[0]:undefined)??slice(Math.max(0,start-1),start)[0]??slice(start,start+1)[0];
 return compactNativeTextRuns([...slice(0,start),{...adjacent,text:text.slice(start,text.length-end)},...slice(original.length-end,original.length)]);
}
export function sourceTextEditorState(block:OcrBaseBlock&{type?:OcrBlockType},plainText:string,heading:boolean,leaderTabPosition?:number):string|undefined{
 const valid=block.nativeTextRuns?.length&&block.nativeTextRuns.map(r=>r.text).join('')===plainText;
 const strong=plainText.match(/\p{L}/u)?.[0];
 const rtl=!!strong&&/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(strong);
 const bulletItems=block.type==='list'?explicitBulletItems(plainText):undefined;
 if(!heading&&!valid&&!rtl&&!bulletItems)return undefined;
 const runs=compactNativeTextRuns(valid?block.nativeTextRuns!:[{text:plainText,fontSizePt:block.nativeFontSizePt}]);
 const textNode=(r:NativeOcrTextRun)=>({type:'text',version:1,text:r.text,format:(r.bold?1:0)|(r.italic?2:0),detail:0,mode:'normal',
  style:[r.fontSizePt===undefined?'':'font-size:'+r.fontSizePt+'pt',r.fontFamily?'font-family:'+r.fontFamily:'',r.bold!==undefined?'font-weight:'+(r.bold?'bold':'normal'):'',r.italic!==undefined?'font-style:'+(r.italic?'italic':'normal'):''].filter(Boolean).join(';')});
 // Preserve measured inline runs inside a native bullet list. Only an
 // explicitly classified, uniformly marked list qualifies.
 if(bulletItems){
  let offset=0;
  const children=bulletItems.map((item,index)=>{
   const start=offset+item.prefix,end=offset+item.raw.length;offset+=item.raw.length+1;
   let cursor=0;
   const itemRuns=runs.flatMap(r=>{const a=Math.max(0,start-cursor),b=Math.min(r.text.length,end-cursor);cursor+=r.text.length;return b>a?[textNode({...r,text:r.text.slice(a,b)})]:[];});
   return {type:'listitem',version:1,value:index+1,format:'',indent:0,direction:rtl?'rtl':null,children:itemRuns};
  });
  return JSON.stringify({root:{type:'root',version:1,format:'',indent:0,direction:null,children:[{type:'list',version:1,listType:'bullet',tag:'ul',start:1,format:'',indent:0,direction:rtl?'rtl':null,children}]}});
 }
 const node={type:heading?'heading':'paragraph',version:1,...(heading?{tag:'h'+(block.headingLevel??2)}:{}),
  format:'',indent:0,direction:rtl?'rtl':null,children:runs.map(textNode),
  ...(leaderTabPosition!==undefined&&Number.isFinite(leaderTabPosition)&&leaderTabPosition>0?{$:{writerTypography:'--writer-tab-stops:right dot '+leaderTabPosition+'pt'}}:{})};
 return JSON.stringify({root:{type:'root',version:1,format:'',indent:0,direction:null,children:[node]}});
}

/** Explicit source note marker, including the documented legacy Symbol bullet. */
export function isSourceNoteMarker(text:string,fontFamily?:string){
 const value=text.trim();return /^[*•†‡⁎]$/u.test(value)||(value==='\uF0B7'&&fontFamily==='Symbol');
}

/** Use a native list only for explicit Unicode bullet evidence, never infer
 * numbering, indentation or replace engineering dashes/signs. */
export function explicitBulletItems(text:string){
 const lines=text.split('\n');
 if(lines.length<2)return;
 const items=lines.map(raw=>({raw,prefix:raw.match(/^\s*•[ \t]+/u)?.[0].length??0}));
 return items.every(item=>item.prefix>0&&item.raw.slice(item.prefix).trim())?items:undefined;
}

/** An explicit leader and terminal integer identify a physical entry, not a prose wrap.
 * Retain literal text; do not infer a table of contents from numbering alone. */
export function isSourceLeaderEntry(text:string):boolean{
 return /^[^\n]*\p{L}[^\n]*?(?:\.{3,}|…{2,})[ \t]*\d+[ \t]*$/u.test(text)&&!text.includes('\n');
}

/** The source paragraph classifier already establishes the shared owner.
 * Auto-flow may remove physical line wrapping, but must not guess whether
 * a hyphen is discretionary or join a source note/tabular sequence. */
export function reflowSourceParagraph<T extends OcrBaseBlock&{type?:OcrBlockType}>(block:T):T{
 if(block.type!=='paragraph'||block.source!=='native-pdf'||(block.lineIds?.length??0)<2||
   !block.text||block.text.includes('\t')||!block.nativeTextRuns?.length||
   block.nativeTextRuns.map(r=>r.text).join('')!==block.text)return block;
 const lines=block.text.split('\n');
 if(lines.length!==block.lineIds?.length||lines.some(line=>!line.trim()||/^[\s]*[•*†‡]/u.test(line)||isSourceLeaderEntry(line)))return block;
 const joins=new Set<number>();let offset=0;
 for(let i=0;i<lines.length-1;i++){
  offset+=lines[i].length;
  if(!/[-−–—\u00ad]\s*$/u.test(lines[i])&&!/^\s/u.test(lines[i+1])&&!/\s$/u.test(lines[i]))joins.add(offset);
  offset++;
 }
 if(!joins.size)return block;
 let index=0;
 const runs=compactNativeTextRuns(block.nativeTextRuns.map(run=>({...run,text:run.text.split('').map(c=>{const n=index++;return joins.has(n)?' ':c;}).join('')})));
 return {...block,text:runs.map(run=>run.text).join(''),nativeTextRuns:runs};
}

/** Export-only replacement of the measured leader span. Prefix and terminal
 * integer retain their original per-run typography and literal characters. */
export function projectNativeLeaderRuns(original:string,runs:readonly NativeOcrTextRun[]|undefined,prefixLength:number,suffixStart:number,suffixLength:number){
 if(!runs?.length||runs.map(run=>run.text).join('')!==original||prefixLength<=0||suffixStart<=prefixLength||suffixLength<=0||suffixStart+suffixLength>original.length)return;
 const slice=(a:number,b:number)=>{let offset=0;return runs.flatMap(run=>{
  const start=Math.max(0,a-offset),end=Math.min(run.text.length,b-offset);offset+=run.text.length;
  return end>start?[{...run,text:run.text.slice(start,end)}]:[];
 });};
 const prefix=slice(0,prefixLength),suffix=slice(suffixStart,suffixStart+suffixLength);
 return compactNativeTextRuns([...prefix,{...prefix.at(-1),text:'\t'},...suffix]);
}
