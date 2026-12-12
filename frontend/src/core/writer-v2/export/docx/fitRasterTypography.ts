import {remapMathLineBreaks} from './remapMathLineBreaks';
import type {PortableParagraphBlock,PortableHeadingBlock,PortableTableBlock,PortableTextStyle} from './types';
import type {RasterTextEvidence,RasterCellEvidence} from '../../../ocr/layout/rasterTypographyEvidence';
const normal=(s:string)=>s.replace(/\s+/gu,' ').trim();
type Paragraph=PortableParagraphBlock|PortableHeadingBlock;
type Cell=PortableTableBlock['rows'][number]['cells'][number];
let canvas:OffscreenCanvas|undefined;
const fontKey=(s:PortableTextStyle)=>JSON.stringify([s.fontFamily,!!s.bold,!!s.italic]);
const measurementFont=(s:PortableTextStyle,size:number,loaded?:ReadonlyMap<string,string>)=>(s.italic?'italic ':'')+(s.bold?'bold ':'')+size+'pt '+(loaded?.get(fontKey(s))??JSON.stringify(s.fontFamily));
function context(){try{return typeof OffscreenCanvas!=='undefined'?(canvas??=new OffscreenCanvas(1,1)).getContext('2d'):typeof document!=='undefined'?document.createElement('canvas').getContext('2d'):null;}catch{return null;}}
const median=(a:number[])=>a.sort((x,y)=>x-y)[Math.floor(a.length/2)];
/** Estimate typography from measured word ink in the requested output face,
 * not from the number of pages desired. Preserve OCR literals and user rich
 * styles; allow ordinary Word overflow when physical evidence is inadequate. */
export function fitRasterTypography<T extends Paragraph>(block:T,evidence:RasterTextEvidence|undefined,available:number,loaded?:ReadonlyMap<string,string>):T{
 if(!evidence?.lines.length||!Number.isFinite(available)||available<=0||block.type==='paragraph'&&block.equationText||block.direction==='rtl'||block.children.length!==1)return block;
 const run=block.children[0],style=run.style;
 if(run.href||style.script||style.letterSpacing!==undefined||!style.fontFamily||!style.fontSize||normal(run.text)!==normal(evidence.text)||normal(evidence.lines.map(l=>l.text).join(' '))!==normal(evidence.text))return block;
 const ctx=context();if(!ctx)return block;
 const originalSize=style.fontSize;
 // Use the existing requested font; the browser/Word can substitute an
 // unavailable face. The size is an estimate, never native glyph metadata.
 ctx.font=measurementFont(style,originalSize,loaded);
 const ratios=evidence.lines.flatMap(l=>l.words.flatMap(w=>{
  if(!/^[\p{L}\p{N}]{3,}$/u.test(w.text)&&!/^[-+−]?[0-9]+(?:[.,][0-9]+)?$/u.test(w.text))return [];
  const m=ctx.measureText(w.text),ink=(m.actualBoundingBoxLeft+m.actualBoundingBoxRight)*.75;
  const h=(m.actualBoundingBoxAscent+m.actualBoundingBoxDescent)*.75;
  if(!(ink>0&&h>0&&w.box.width>0&&w.box.height>0))return [];
  const ratio=w.box.width/ink,hr=w.box.height/h;
  return ratio>0&&hr>0&&Math.max(ratio/hr,hr/ratio)<1.8?[ratio]:[];
 }));
 if(!ratios.length)return block;
 const estimate=median(ratios)*originalSize;
 // The source line's own measured lane is the limit, not a page quota.
 const limits=evidence.lines.map(l=>{const m=ctx.measureText(l.text).width*.75;return m>0?available/m*originalSize:Infinity;});
 const capped=Math.min(estimate,...limits);
 if(capped<estimate*.85)return block; // conflicting glyph/line scale; retain editable flow
 const fontSize=Math.floor(capped*2)/2;
 if(!Number.isFinite(fontSize)||fontSize<1||fontSize>144)return block;
 // Hard source line breaks need a resolved measurement face. Otherwise the
 // target Word renderer can wrap each already-broken line a second time.
 // Preserve the existing editable paragraph and its literal spacing while
 // retaining measured size and pitch; do not force a page count.
 const text=loaded?.has(fontKey(style))?evidence.lines.map(l=>l.text).join('\n'):run.text;
 const sourceMath=block.type==='paragraph'&&block.sourceMath?remapMathLineBreaks(block.sourceMath,run.text,text):undefined;
 if(block.type==='paragraph'&&block.sourceMath&&!sourceMath)return block;
 const pitches=evidence.lines.slice(1).map((l,i)=>l.box.y-evidence.lines[i].box.y).filter(v=>Number.isFinite(v)&&v>0);
 const pitch=pitches.length?median(pitches):Math.max(...evidence.lines.map(l=>l.box.height));
 if(!Number.isFinite(pitch)||pitch<=0)return block;
 return {...block,...(sourceMath?{sourceMath}:{}),children:[{...run,text,style:{...style,fontSize}}],sourceLineMinimum:true,typography:{...block.typography,linePoints:Math.max(pitch,fontSize)}};
}
/** Measured cell geometry and literal must agree before adjusting its text
 * size/insets. Empty/unread, complex and multi-line cells retain ordinary flow. */
export function fitRasterCell(cell:Cell,evidence:RasterCellEvidence|undefined,loaded?:ReadonlyMap<string,string>):Cell{
 if(!evidence||cell.children.length!==1||cell.children[0].type!=='paragraph'||!cell.width||Math.abs(cell.width-evidence.box.width)>.1*evidence.box.width)return cell;
 const ink=evidence.lines[0]?.box,b=evidence.box;if(!ink)return cell;
 const left=ink.x-b.x,right=b.x+b.width-ink.x-ink.width,top=ink.y-b.y,bottom=b.y+b.height-ink.y-ink.height;
 if([left,right,top,bottom].some(v=>!Number.isFinite(v)||v<-.1))return cell;
 // Leave trailing horizontal clearance available for the actual substituted font.
 const fitted=fitRasterTypography(cell.children[0],evidence,cell.width-Math.max(0,left),loaded);if(fitted===cell.children[0])return cell;
 const run=fitted.children[0],ctx=context();if(!ctx||!run.style.fontSize||!run.style.fontFamily)return cell;
 ctx.font=measurementFont(run.style,run.style.fontSize,loaded);
 const m=ctx.measureText(run.text),inkHeight=(m.actualBoundingBoxAscent+m.actualBoundingBoxDescent)*.75;
 const lineHeight=Math.max(fitted.typography?.linePoints??0,(m.fontBoundingBoxAscent+m.fontBoundingBoxDescent)*.75);
 if(!Number.isFinite(lineHeight)||!Number.isFinite(inkHeight)||lineHeight<=0)return cell;
 // The source inset ends at visible ink, not the top of a Word line box.
 // Debit the measured extra line leading once, preserving the original
 // vertical center and allowing normal growth on conflicting metrics.
 const extra=Math.max(0,lineHeight-inkHeight);
 return {...cell,style:{...cell.style,sourceAlignment:'left',sourceInsets:{...cell.style?.sourceInsets,left:Math.max(0,left),right:0,top:Math.max(0,top-extra/2),bottom:Math.max(0,bottom-extra/2)}},children:[{...fitted,typography:{left:undefined,right:undefined,firstLine:undefined,line:undefined,linePoints:undefined,tabInterval:undefined,tabStops:undefined,...fitted.typography,before:0,after:0}}]};
}
