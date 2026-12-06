import {execute,deserialize,serialize,type Table,type Command} from './core.js';
import {documentLayout,type FontMetrics,type DocumentLayout} from './document-layout.js';
import {fromWriterV2,ptToPx,pxToPt,type LegacyWriterTable} from './writer-adapter.js';
import type {TextRun} from './content.js';
/** Host boundary: all geometry is in physical PDF points, table local origin top-left. */
export interface Point {x:number;y:number}
export interface PointRect extends Point {width:number;height:number}
export interface PageBasis {x:number;y:number;width:number;height:number;rotation:0|90|180|270;userUnit:number}
export interface PointFontMetrics {widthPt(text:string,run:TextRun):number}
export interface PointTableLayout {tableId:string;revision:number;widthPt:number;heightPt:number;columnsPt:number[];rowsPt:number[];headerHeightPt:number;headerRows:number;cells:(PointRect&{id:string})[];draw:TableDraw[];warnings:string[]}
export type TableDraw = {kind:'fill';rect:PointRect;color:string}|{kind:'line';from:Point;to:Point;widthPt:number;color:string;style:'single'|'dashed'|'dotted'|'double'|'none'}|{kind:'text';cellId:string;at:Point;run:TextRun;sizePt:number;widthPt:number;lineTopPt:number;lineBottomPt:number};
export function layoutInPoints(t:Table,options:{widthPt?:number;mode?:'page'|'content'|'fixed';metrics?:PointFontMetrics}={}):PointTableLayout {
 const metrics:FontMetrics|undefined=options.metrics?{width:(text,run)=>ptToPx(options.metrics!.widthPt(text,{...run,size:pxToPt(run.size??14)}))}:undefined;
 const l=documentLayout(t,{width:options.widthPt===undefined?undefined:ptToPx(options.widthPt),mode:options.mode,metrics});return toPointLayout(t,l);
}
function toPointRect(r:PointRect):PointRect{return {x:pxToPt(r.x),y:pxToPt(r.y),width:pxToPt(r.width),height:pxToPt(r.height)};}
function toPointLayout(t:Table,l:DocumentLayout):PointTableLayout{
 const draw:TableDraw[]=[];
 for(const c of l.cells){const cell=t.cells[c.id],s=cell.style??{},f=l.flows[c.id],pad=Number.isFinite(s.padding)?Math.max(0,s.padding!):7;
  if(s.background)draw.push({kind:'fill',rect:toPointRect(c),color:s.background});
  const dy=Math.max(0,c.height-f.height)*(s.verticalAlign==='bottom'?1:s.verticalAlign==='middle'?.5:0);
  for(const line of f.lines){const remaining=Math.max(0,c.width-2*pad-line.width),dx=remaining*(s.align==='right'?1:s.align==='center'?.5:0);const gaps=line.parts.filter(p=>/^\s+$/u.test(p.run.text)).length;const justify=s.align==='justify'&&line!==f.lines.at(-1)&&gaps>0;let extra=0;
   for(const p of line.parts){const top=line.y+(p.run.script==='sub'?line.height*.32:p.run.script==='super'?0:Math.max(0,(line.height-p.size)/2));draw.push({kind:'text',cellId:c.id,at:{x:pxToPt(c.x+pad+dx+p.x+extra),y:pxToPt(c.y+dy+top)},run:{...p.run,size:pxToPt(p.run.size??14)},sizePt:pxToPt(p.size),widthPt:pxToPt(p.width),lineTopPt:pxToPt(c.y+dy+line.y),lineBottomPt:pxToPt(c.y+dy+line.y+line.height)});if(justify&&/^\s+$/u.test(p.run.text))extra+=remaining/gaps;}
  }
 }
 for(const e of l.edges)draw.push({kind:'line',from:{x:pxToPt(e.x1),y:pxToPt(e.y1)},to:{x:pxToPt(e.x2),y:pxToPt(e.y2)},widthPt:pxToPt(e.width),color:e.color,style:e.style??'single'});
 return {tableId:t.id,revision:t.revision,widthPt:pxToPt(l.width),heightPt:pxToPt(l.height),columnsPt:l.widths.map(pxToPt),rowsPt:l.heights.map(pxToPt),headerHeightPt:pxToPt(l.headerHeight),headerRows:l.headerRows,cells:l.cells.map(c=>({...toPointRect(c),id:c.id})),draw,warnings:l.warnings};
}
/** Page-local displayed coordinates use bottom-left, matching WriterPdfFlowSlot. */
export function localToDisplayed(p:Point,rect:PointRect):Point{return {x:rect.x+p.x,y:rect.y+rect.height-p.y};}
export function displayedToLocal(p:Point,rect:PointRect):Point{return {x:p.x-rect.x,y:rect.y+rect.height-p.y};}
/** Same basis as DocSpace pdfFlowPageBasis.ts; no zoom or device-pixel factor. */
export function displayedToPdf(p:Point,b:PageBasis):Point{const s=b.userUnit;switch(b.rotation){case 0:return{x:b.x+p.x/s,y:b.y+p.y/s};case 90:return{x:b.x+(b.height-p.y)/s,y:b.y+p.x/s};case 180:return{x:b.x+(b.width-p.x)/s,y:b.y+(b.height-p.y)/s};case 270:return{x:b.x+p.y/s,y:b.y+(b.width-p.x)/s};}}
export function pdfToDisplayed(p:Point,b:PageBasis):Point{const x=(p.x-b.x)*b.userUnit,y=(p.y-b.y)*b.userUnit;switch(b.rotation){case 0:return{x,y};case 90:return{x:y,y:b.height-x};case 180:return{x:b.width-x,y:b.height-y};case 270:return{x:b.width-y,y:x};}}
export function hitTestPoint(l:PointTableLayout,p:Point):string|undefined{return l.cells.find(c=>p.x>=c.x&&p.x<c.x+c.width&&p.y>=c.y&&p.y<c.y+c.height)?.id;}
export interface WriterTableElementPort {id:string;type:string;tableData?:LegacyWriterTable;tableProData?:Table;rect:PointRect;pageId?:string;pageIndex:number;documentFingerprint:string;updatedAt:string}
export interface WriterUpdateCommand {type:'UPDATE_WRITER_ELEMENT';id:string;patch:{tableProData:Table;updatedAt:string};now:string}
/** Host owns persistence, history and current document. No independent TableSession. */
export function readWriterTable(e:WriterTableElementPort):{table:Table;warnings:string[]}{if(e.tableProData){const r=deserialize(serialize(e.tableProData));return {table:r.table,warnings:r.messages};}if(!e.tableData)throw Error('No table content on this element');return fromWriterV2(e.tableData,e.id);}
export function buildWriterUpdate(e:WriterTableElementPort,cmd:Command,now:string):{command:WriterUpdateCommand;table:Table;warnings:string[]}{const r=readWriterTable(e),table=execute(r.table,cmd);return {table,warnings:r.warnings,command:{type:'UPDATE_WRITER_ELEMENT',id:e.id,patch:{tableProData:table,updatedAt:now},now}};}
