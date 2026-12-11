import type {OcrAffineTransform,OcrAnyBlock,OcrTableBlock,OcrWord,PdfRect} from '../ocr/types';
import {detectOcrTables} from '../ocr/tables/ocrTableDetector';
import {projectRectWithAffineTransform} from '../ocr/ocrViewportGeometry';
import {invertAffineMatrix} from '../cad-geometry/matrix';
const project=(rect:PdfRect,t:OcrAffineTransform)=>projectRectWithAffineTransform(rect,t);
const bottom=(r:PdfRect)=>r.y+r.height;
const right=(r:PdfRect)=>r.x+r.width;
/** Conservative caption-led reuse of the established borderless OCR detector.
 * A compact numeric matrix with independently witnessed column alignment may
 * be inferred, including explicit empty positions. Ambiguous prose stays text. Never consume ruled table owners.
 * This is a draft reading with an advisory, not a new authoritative grid. */
export function recoverCaptionedBorderlessTables(words:readonly OcrWord[],blocks:readonly OcrAnyBlock[],transform:OcrAffineTransform,pageIndex:number,pageWidth:number,pageHeight:number):OcrTableBlock[]{
 const inverse=invertAffineMatrix([...transform]);if(!inverse)return [];
 const spatial=blocks.map(block=>({block,box:project(block.rect,transform)}));
 const claimed=new Set<string>(),tables:OcrTableBlock[]=[];
 const display=words.map(word=>({...word,bbox:project(word.bbox,transform)}));
 for(const {block:caption,box} of spatial){
  if(caption.type!=='caption'||!/^\s*table\s+\d/i.test(caption.text??''))continue;
  const next=spatial.filter(s=>s.box.y>=bottom(box)&&['caption','heading','table','figure'].includes(s.block.type)).sort((a,b)=>a.box.y-b.box.y)[0];
  const captionWords=new Set(caption.wordIds??[]);
  const region=display.filter(w=>!claimed.has(w.id)&&!captionWords.has(w.id)&&w.bbox.y>=bottom(box)-.05&&bottom(w.bbox)<=(next?.box.y??pageHeight)&&w.bbox.height>0&&w.bbox.width>0);
  const sorted=region.slice().sort((a,b)=>a.bbox.y-b.bbox.y||a.bbox.x-b.bbox.x);
  const rows:OcrWord[][]=[];
  for(const w of sorted){const last=rows.at(-1);if(last&&Math.abs(w.bbox.y-last[0].bbox.y)<=.4*Math.min(w.bbox.height,last[0].bbox.height))last.push(w);else rows.push([w]);}
  const selected:OcrWord[][]=[];let lastBottom=bottom(box),lastTop:number|undefined,rowPitch:number|undefined;
  for(const [index,row] of rows.entries()){
   const h=Math.max(...row.map(w=>w.bbox.height)),top=Math.min(...row.map(w=>w.bbox.y));
   // Caption gap and table row pitch are separate measured quantities.
   // Wide engineering rows are legitimate; once two rows establish a pitch,
   // do not extend through a distant paragraph or a discontinuous row band.
   const maxGap=rowPitch===undefined?4*h:Math.max(4*h,1.35*rowPitch-h);
   // A bounded singleton may be a sparse row. The shared detector must
   // corroborate its lane and pitch; trailing singletons stay prose.
   const boundedSparse=row.length===1&&selected.length>=2&&rows[index-1]?.length>=2&&rows[index+1]?.length>=2&&rowPitch!==undefined;
   if((row.length<2&&!boundedSparse)||top-lastBottom>maxGap||row.some(w=>w.text.length>80))break;
   if(lastTop!==undefined){
    const pitch=top-lastTop;
    if(rowPitch!==undefined&&(pitch<.65*rowPitch||pitch>1.35*rowPitch))break;
    rowPitch=rowPitch===undefined?pitch:(rowPitch+pitch)/2;
   }
   selected.push(row);lastTop=top;lastBottom=Math.max(...row.map(w=>bottom(w.bbox)));
  }
  if(selected.length<3)continue;
  const tokens=selected.flat(),tokenIds=new Set(tokens.map(w=>w.id));
  const found=detectOcrTables({words:tokens,pageWidth,pageHeight,pageIndex,coordinateOrigin:'top-left',minRows:3,minColumns:2});
  if(found.length!==1)continue;
  const table=found[0],ids=new Set(table.wordIds??[]);
  if(ids.size!==tokenIds.size||[...tokenIds].some(id=>!ids.has(id))||table.rows.length!==selected.length)continue;
  const header=table.rows[0].cells,columns=header.length;
  // Header and at least one complete numeric body row corroborate the
  // grid. Sparse rows can occupy existing columns, not invent new ones.
  const numeric=(text:string)=>/^[+−-]?\d+(?:[.,]\d+)?(?:\s*[%°])?$/u.test(text.trim());
  const body=table.rows.slice(1);
  if(columns<2||header.some(c=>!c.text.trim()||c.text.split(/\s+/u).length>4)||
    !body.some(row=>row.cells.length===columns&&row.cells.every(c=>c.text.trim())&&row.cells.some(c=>numeric(c.text)))||
    body.some((row,i)=>{
     if(row.cells.length!==columns||!row.cells[0].text.trim())return true;
     const occupied=row.cells.filter(c=>c.text.trim()).length;
     if(occupied===1)return i===0||i===body.length-1||[body[i-1],body[i+1]].some(neighbor=>neighbor.cells.filter(c=>c.text.trim()).length<2||!neighbor.cells.some(c=>numeric(c.text)));
     return !row.cells.some(c=>numeric(c.text));
    }))continue;
  const cellOwners=new Map<string,string[]>(),seen=new Set<string>();
  const valid=table.rows.every(row=>row.cells.every(cell=>{
   const owner=tokens.filter(w=>w.bbox.x+w.bbox.width/2>=cell.bbox.x-.05&&w.bbox.x+w.bbox.width/2<right(cell.bbox)+.05&&w.bbox.y+w.bbox.height/2>=cell.bbox.y-.05&&w.bbox.y+w.bbox.height/2<bottom(cell.bbox)+.05);
   if(owner.some(w=>seen.has(w.id)))return false;
   owner.forEach(w=>seen.add(w.id));cellOwners.set(cell.id,owner.map(w=>w.id));
   return owner.sort((a,b)=>a.bbox.x-b.bbox.x).map(w=>w.text).join(' ').trim()===cell.text;
  }));
  if(!valid||seen.size!==tokenIds.size)continue;
  const id='native-borderless-'+pageIndex+'-'+caption.id;
  tables.push({...table,id,source:'native-pdf',verificationStatus:'draft',readingWarnings:['Borderless table inferred from numbered caption and aligned compact numeric rows; review against the original.'],
   rect:project(table.rect,inverse),bbox:project(table.bbox??table.rect,inverse),
   rows:table.rows.map((row,r)=>({...row,id:id+':r'+r,cells:row.cells.map((cell,c)=>({...cell,id:id+':r'+r+':c'+c,bbox:project(cell.bbox,inverse),sourceRunIds:cellOwners.get(cell.id)}))}))});
  for(const id of ids)claimed.add(id);
 }
 return tables;
}
