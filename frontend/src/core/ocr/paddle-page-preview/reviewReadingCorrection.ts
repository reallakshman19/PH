import type {OcrAnyBlock,OcrDocumentResult,OcrTableCell} from '../types';
import {createOcrCorrection,type OcrCorrection} from '../ocrCorrections';
import {resolveOcrSourcePageIndex} from '../ocrPageSourceIndex';
import type {OcrLineReadingPair} from './compareOcrLineReadings';
/** An alternate is only a proposed reading. An explicit user choice may
 * update the existing correction ledger when the source owner and displayed
 * reading still identify the same current target. No new OCR coordinates. */
export function reviewedReadingCorrection(input:{
 raw:OcrDocumentResult|null;current:OcrDocumentResult|null;documentFingerprint:string;
 pageIndex:number;pair:OcrLineReadingPair;corrections:readonly OcrCorrection[];id:string;now?:string;
}):OcrCorrection|undefined{
 const {raw,current,documentFingerprint,pageIndex,pair,corrections}=input;
 if(pair.agrees||!pair.alternate.text.trim()||raw?.documentFingerprint!==documentFingerprint||current?.documentFingerprint!==documentFingerprint)return;
 const rawPages=raw.pages.filter((p,i)=>resolveOcrSourcePageIndex(p,i)===pageIndex);
 const currentPages=current.pages.filter((p,i)=>resolveOcrSourcePageIndex(p,i)===pageIndex);
 if(rawPages.length!==1||currentPages.length!==1)return;
 const r=rawPages[0],c=currentPages[0];
 if(r.pageId!==c.pageId||r.geometryProvenance!=='pdf-user-space-v2'||c.geometryProvenance!=='pdf-user-space-v2')return;
 const rawLines=r.lines?.filter(l=>l.id===pair.primary.id)??[],lines=c.lines?.filter(l=>l.id===pair.primary.id)??[];
 if(rawLines.length!==1||lines.length!==1)return;
 const original=rawLines[0],line=lines[0];
 const sameBox=(a:typeof line.bbox,b:typeof line.bbox)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
 if(line.text!==pair.primary.text||!sameBox(line.bbox,pair.primary.bbox)||!sameBox(original.bbox,line.bbox))return;
 const ownsLine=(b:OcrAnyBlock)=>b.lineIds?.includes(line.id)||b.type==='table'&&original.wordIds.length>0&&(b.rows??[]).some(row=>row.cells.some(cell=>original.wordIds.every(id=>(cell.sourceRunIds??cell.wordIds??[]).includes(id))));
 const owners=r.blocks.filter(ownsLine);
 if(owners.length!==1||owners[0].type==='equation')return;
 const owner=owners[0];
 const currentOwners=c.blocks.filter(ownsLine);
 if(currentOwners.length!==1||currentOwners[0].id!==owner.id||currentOwners[0].type!==owner.type)return;
 const scoped=corrections.filter(x=>x.documentFingerprint===documentFingerprint&&x.pageIndex===pageIndex&&(!x.pageId||x.pageId===r.pageId));
 // A line edit must not erase an explicit block correction or independent
 // word corrections. Those remain editable through the existing review UI.
 if(scoped.some(x=>x.targetType==='block'&&x.targetId===owner.id))return;
 const wordIds=original.wordIds;
 if(owner.type==='table'){
  const currentOwner=currentOwners[0];if(currentOwner.type!=='table'||!wordIds.length)return;
  const ids=(cell:OcrTableCell)=>cell.sourceRunIds??cell.wordIds??[];
  const rawCells=(owner.rows??[]).flatMap(row=>row.cells).filter(cell=>ids(cell).some(id=>wordIds.includes(id)));
  const currentCells=(currentOwner.rows??[]).flatMap(row=>row.cells).filter(cell=>ids(cell).some(id=>wordIds.includes(id)));
  if(rawCells.length!==1||currentCells.length!==1)return;
  const cell=rawCells[0],display=currentCells[0];
  const exactIds=(a:string[],b:string[])=>a.length===b.length&&a.every((id,i)=>id===b[i]);
  if(cell.id!==display.id||cell.text!==original.text||display.text!==line.text||!sameBox(cell.bbox,display.bbox)||
    !exactIds(ids(cell),wordIds)||!exactIds(ids(display),wordIds))return;
  // Repeated IDs anywhere in the table must not authorize another cell.
  const globalOwners=r.blocks.flatMap(b=>b.type==='table'?(b.rows??[]).flatMap(row=>row.cells.filter(c=>ids(c).some(id=>wordIds.includes(id)))):[]);
  if(globalOwners.length!==1||scoped.some(x=>x.targetType==='word'&&wordIds.includes(x.targetId)||x.targetType==='line'&&x.targetId===line.id))return;
  const existing=scoped.find(x=>x.targetType==='tableCell'&&x.targetId===cell.id);
  if(existing&&existing.originalText!==cell.text)return;
  return createOcrCorrection({id:existing?.id??input.id,documentFingerprint,pageId:r.pageId,pageIndex,targetId:cell.id,targetType:'tableCell',
   originalText:cell.text,correctedText:pair.alternate.text,bbox:cell.bbox,now:input.now});
 }
 const single=wordIds.length===1?r.words?.filter(w=>w.id===wordIds[0]):undefined;
 const currentSingle=wordIds.length===1?c.words?.filter(w=>w.id===wordIds[0]):undefined;
 const word=single?.length===1&&currentSingle?.length===1&&single[0].text===original.text&&currentSingle[0].text===line.text?single[0]:undefined;
 const targetType=word?'word':'line',targetId=word?.id??line.id;
 if(scoped.some(x=>(x.targetType==='word'&&wordIds.includes(x.targetId)||x.targetType==='line'&&x.targetId===line.id)&&(x.targetType!==targetType||x.targetId!==targetId)))return;
 const existing=scoped.find(x=>x.targetType===targetType&&x.targetId===targetId);
 if(existing&&existing.originalText!==(word?.text??original.text))return;
 return createOcrCorrection({id:existing?.id??input.id,documentFingerprint,pageId:r.pageId,pageIndex,
  targetId,targetType,originalText:word?.text??original.text,correctedText:pair.alternate.text,
  bbox:word?.bbox??original.bbox,now:input.now});
}
