import type {OcrPageResult,OcrAnyBlock} from '../types';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import {projectNativeLeaderRuns} from '../nativeOcrTextRuns';
import {resolveOcrSourcePageIndex} from '../ocrPageSourceIndex';
import {WRITER_PAGE_PRESETS,type WriterPageSetupV2} from '../../writer-v2/types';

export interface SourceLeaderEntry {text:string;tabPosition:number;block:OcrAnyBlock}
/** A real dot-leader lane requires multiple measured native entries sharing
 * a terminal right edge. An isolated dotted sentence is not a TOC. */
export function sourceLeaderProjection(page:OcrPageResult,setup:WriterPageSetupV2=WRITER_PAGE_PRESETS.Letter):Map<string,SourceLeaderEntry>{
 const output=new Map<string,SourceLeaderEntry>();
 if(page.geometryProvenance!=='pdf-user-space-v2'||!page.viewportTransform)return output;
 const lines=new Map((page.lines??[]).map(line=>[line.id,line]));
 const lineCounts=new Map<string,number>(),lineClaims=new Map<string,number>();
 for(const line of page.lines??[])lineCounts.set(line.id,(lineCounts.get(line.id)??0)+1);
 for(const b of page.blocks)for(const id of b.lineIds??[])lineClaims.set(id,(lineClaims.get(id)??0)+1);
 const pageIndex=resolveOcrSourcePageIndex(page,-1);
 if(pageIndex<0)return output;
 const ids=new Map<string,number>();
 for(const b of page.blocks)ids.set(b.id,(ids.get(b.id)??0)+1);
 const candidates=page.blocks.flatMap(block=>{
  if(block.type!=='paragraph'||block.source!=='native-pdf'||ids.get(block.id)!==1||block.lineIds?.length!==1||
    !block.text||block.nativeTextRuns?.map(run=>run.text).join('')!==block.text)return [];
  const line=lines.get(block.lineIds[0]);if(!line||line.text!==block.text||lineCounts.get(line.id)!==1||lineClaims.get(line.id)!==1||line.pageIndex!==pageIndex||(page.pageId&&line.pageId&&line.pageId!==page.pageId))return [];
  const match=/^([^\n]*?\p{L}[^\n]*?)[ \t]*(?:\.{3,}|…{2,})[ \t]*(\d+)[ \t]*$/u.exec(block.text);
  if(!match||/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(match[1]))return [];
  const rect=projectRectWithAffineTransform(line.bbox,page.viewportTransform!);
  if(![rect.x,rect.y,rect.width,rect.height].every(Number.isFinite)||rect.width<=0||rect.height<=0)return [];
  const prefix=match[1].trimEnd(),suffix=match[2];
  return [{block,text:prefix+'\t'+suffix,prefixLength:prefix.length,suffixStart:block.text.lastIndexOf(suffix),rect,end:rect.x+rect.width}];
 });
 const usable=setup.width-setup.marginLeft-setup.marginRight;
 for(const item of candidates){
  const lane=candidates.filter(other=>Math.abs(other.end-item.end)<=Math.min(other.rect.height,item.rect.height)/2);
  if(lane.length<3)continue;
  const edges=lane.map(other=>other.end).sort((a,b)=>a-b),end=edges[Math.floor(edges.length/2)];
  const position=Math.min(usable,end-setup.marginLeft);
  if(!Number.isFinite(position)||position<=Math.max(0,item.rect.x-setup.marginLeft)+item.rect.height)continue;
  const runs=projectNativeLeaderRuns(item.block.text!,item.block.nativeTextRuns,item.prefixLength,item.suffixStart,item.text.split('\t')[1].length);if(!runs||runs.map(r=>r.text).join('')!==item.text)continue;
  output.set(item.block.id,{text:item.text,tabPosition:position,block:{...item.block,text:item.text,nativeTextRuns:runs}});
 }
 return output;
}
