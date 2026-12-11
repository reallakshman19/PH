import type {OcrAnyBlock,OcrPageResult,OcrTableBlock,OcrTableCell,OcrWord,PdfRect} from './types';
import {sameFootprint} from './ocrMixedTableOwnership';
import {hasFullySuppressedGridCustody} from './suppressedGridCustody';
import {resolveOcrSourcePageIndex} from './ocrPageSourceIndex';
const table=(b:OcrAnyBlock):b is OcrTableBlock=>b.type==='table'&&!!b.rows?.length;
const read=(s:string)=>s.normalize('NFC').replace(/\s+/gu,' ').trim();
const ids=(c:OcrTableCell)=>c.wordIds??c.sourceRunIds??[];
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
const contains=(outer:PdfRect,inner:PdfRect)=>valid(outer)&&valid(inner)&&inner.x>=outer.x&&inner.y>=outer.y&&inner.x+inner.width<=outer.x+outer.width&&inner.y+inner.height<=outer.y+outer.height;
const compatible=(native:PdfRect,raster:PdfRect)=>sameFootprint(native,raster)||contains(native,raster);
type Plan={native:OcrTableBlock;raster:OcrTableBlock;recovered:Map<string,OcrTableCell>};
export interface RecoveredGrid{blocks:OcrAnyBlock[];consumed:Set<OcrAnyBlock>;recoveredWords:Map<string,string>;cellIds:string[]}
/** Transfer only OCR readings into explicitly suppressed, geometrically
 * corroborated cells. A native grid is physical evidence, not text truth.
 * Conflicting nonempty cells and ambiguous grid/word owners remain separate. */
export function recoverSuppressedGrid(native:OcrPageResult,scan:OcrPageResult|undefined):RecoveredGrid{
 const empty=():RecoveredGrid=>({blocks:native.blocks,consumed:new Set<OcrAnyBlock>(),recoveredWords:new Map<string,string>(),cellIds:[]});
 if(native.geometryProvenance!=='pdf-user-space-v2'||scan?.geometryProvenance!=='pdf-user-space-v2'||!['success','complete'].includes(scan.status))return empty();
 if(resolveOcrSourcePageIndex(native,-1)<0||resolveOcrSourcePageIndex(native,-1)!==resolveOcrSourcePageIndex(scan,-1)||
  (native.pageId&&scan.pageId&&native.pageId!==scan.pageId))return empty();
 const ns=native.blocks.filter(table),rs=scan.blocks.filter(table);
 const byWord=new Map<string,OcrWord>();const ambiguous=new Set<string>();
 for(const w of scan.words??[]){if(byWord.has(w.id))ambiguous.add(w.id);byWord.set(w.id,w);}
 const nativeIds=new Set((native.words??[]).map(w=>w.id));
 const owners=new Map<string,Set<OcrAnyBlock>>();
 for(const b of scan.blocks){const all=new Set([...(b.wordIds??[]),...(b.type==='table'?(b.rows??[]).flatMap(r=>r.cells.flatMap(ids)):[])]);
  for(const id of all){const set=owners.get(id)??new Set<OcrAnyBlock>();set.add(b);owners.set(id,set);}}
 const cellWordCounts=new Map<string,number>();
 for(const r of rs)for(const row of r.rows)for(const cell of row.cells)for(const id of new Set(ids(cell)))cellWordCounts.set(id,(cellWordCounts.get(id)??0)+1);
 const plans:Plan[]=[];
 for(const n of ns){
  if(!n.rows.some(r=>r.cells.some(c=>c.sourceVisibility==='suppressed')))continue;
  for(const r of rs){
   if(!compatible(n.rect,r.rect)||n.rows.length!==r.rows.length)continue;
   let anchors=0,valid=true;const recovered=new Map<string,OcrTableCell>(),used=new Set<string>();
   for(let i=0;i<n.rows.length&&valid;i++){
    const a=n.rows[i].cells,b=r.rows[i].cells;
    if(a.length!==b.length){valid=false;break;}
    for(let j=0;j<a.length;j++){
     const x=a[j],y=b[j];
     if(!compatible(x.bbox,y.bbox)||(x.rowSpan??1)!==(y.rowSpan??1)||(x.colSpan??1)!==(y.colSpan??1)){valid=false;break;}
     const ownedIds=ids(y);
     if(y.text.trim()&&(!ownedIds.length||ownedIds.some(id=>cellWordCounts.get(id)!==1||!byWord.has(id)||!contains(x.bbox,byWord.get(id)!.bbox)))){valid=false;break;}
     if(x.sourceVisibility==='suppressed'&&!x.text.trim()&&y.text.trim()){
      const words=ids(y),tokens=words.map(id=>byWord.get(id));
      if(!words.length||new Set(words).size!==words.length||words.some(id=>ambiguous.has(id)||nativeIds.has(id)||used.has(id)||owners.get(id)?.size!==1||!owners.get(id)?.has(r))||
       tokens.some(w=>!w)||read(tokens.map(w=>w!.text).join(' '))!==read(y.text)){valid=false;break;}
      words.forEach(id=>used.add(id));
      recovered.set(x.id,{...x,text:y.text,confidence:y.confidence,wordIds:[...words],sourceRunIds:undefined,runs:undefined,sourceVisibility:'raster-recovered'});
     }else if(read(x.text)===read(y.text)){if(x.text.trim())anchors++;}
     else{valid=false;break;}
    }
   }
   // A fully suppressed grid has no visible literal anchor. Require a
   // unique source-custodied matrix and matching full cell geometry instead.
   // The only inserted strings are observed raster words; never native hidden text.
   const custodyAnchor=!anchors&&valid&&recovered.size>0&&hasFullySuppressedGridCustody(native,n,r);
   if(valid&&(anchors||custodyAnchor)&&recovered.size)plans.push({native:n,raster:r,recovered});
  }
 }
 const result=empty();
 const counts=new Map<OcrTableBlock,number>();
 for(const plan of plans)for(const b of [plan.native,plan.raster])counts.set(b,(counts.get(b)??0)+1);
 const accepted=plans.filter(p=>counts.get(p.native)===1&&counts.get(p.raster)===1);
 if(!accepted.length)return result;
 const byNative=new Map(accepted.map(p=>[p.native,p]));
 result.blocks=native.blocks.map(b=>{
  const plan=byNative.get(b as OcrTableBlock);if(!plan)return b;
  result.consumed.add(plan.raster);
  const rows=plan.native.rows.map(row=>({...row,cells:row.cells.map(c=>{
   const restored=plan.recovered.get(c.id);if(!restored)return c;
   result.cellIds.push(c.id);
   for(const id of ids(restored))result.recoveredWords.set(id,plan.native.id);
   return restored;
  })}));
  return {...plan.native,rows,wordIds:[...new Set([...(plan.native.wordIds??[]),...Array.from(plan.recovered.values()).flatMap(ids)])],
   text:rows.map(row=>row.cells.map(c=>c.text).join('\t')).join('\n'),verificationStatus:'draft' as const};
 });
 return result;
}
