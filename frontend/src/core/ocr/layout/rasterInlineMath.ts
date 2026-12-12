import type {OcrPageResult,OcrAnyBlock} from '../types';
import type {SourceMathProjection,SourceMathSpan} from '../../document-source/nativeMathProjection';
import {currentRasterSymbols} from '../engines/rasterSymbolEvidence';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
const variable=/^\p{L}$/u;
const relation=/[=≈≠≤≥∝]/u;
const formula=/^\p{L}\s*[=≈≠≤≥∝]\s*[+−-]?(?:\p{L}{1,3}|\d+(?:\.\d+)?)(?:\s*[+−×·*/-]\s*(?:\p{L}{1,3}|\d+(?:\.\d+)?))*$/u;
const stripEnd=(s:string)=>s.replace(/[.,;:]$/u,'');
/** Project only observed, bounded inline algebra. This is editable OCR,
 * not a verified equation or a new symbol reading. Keep prose and punctuation
 * as separate native runs; decline ambiguous continuation and scalar IDs. */
export function createRasterInlineMathProjector(page:OcrPageResult):(block:OcrAnyBlock)=>SourceMathProjection|undefined {
 const transform=page.viewportTransform;
 if(page.pageType!=='scanned'||page.geometryProvenance!=='pdf-user-space-v2'||!transform)return ()=>undefined;
 const index=page.pageIndex??page.pageNumber-1;
 const words=new Map<string,NonNullable<OcrPageResult['words']>[number]>(),duplicates=new Set<string>();
 for(const w of page.words??[]){if(words.has(w.id))duplicates.add(w.id);words.set(w.id,w);}
 const lines=new Map<string,NonNullable<OcrPageResult['lines']>[number]>(),duplicateLines=new Set<string>();
 for(const l of page.lines??[]){if(lines.has(l.id))duplicateLines.add(l.id);lines.set(l.id,l);}
 const claims=new Map<string,number>();
 for(const b of page.blocks)for(const id of new Set([...(b.wordIds??[]),...(b.rows??[]).flatMap(r=>r.cells.flatMap(c=>c.wordIds??[]))]))claims.set(id,(claims.get(id)??0)+1);
 const display=(r:OcrAnyBlock['rect'])=>projectRectWithAffineTransform(r,transform);
 return block=>{
  const text=block.text??'',ids=block.wordIds??[];
  if(block.type!=='paragraph'||block.source==='native-pdf'||!ids.length||!block.lineIds?.length||!relation.test(text)||!text.match(/\p{L}{4,}/u)||new Set(ids).size!==ids.length)return;
  const tokens=[...text.matchAll(/\S+/gu)];
  if(tokens.length!==ids.length)return;
  const owned=ids.map(id=>words.get(id));
  if(owned.some((w,i)=>!w||duplicates.has(ids[i])||claims.get(ids[i])!==1||w.text!==tokens[i][0]||w.pageIndex!==index||w.source==='native-pdf'||(page.pageId&&w.pageId!==page.pageId)))return;
  const spans:SourceMathSpan[]=[];
  for(let i=0;i<tokens.length;i++){
   // A source word may contain the relation, or its left variable may be
   // the preceding independently positioned word. No search across lines.
   let last=i;
   if(variable.test(tokens[i][0])&&/^[=≈≠≤≥∝]/u.test(tokens[i+1]?.[0]??''))last=i+1;
   const start=tokens[i].index!,end=tokens[last].index!+stripEnd(tokens[last][0]).length;
   const literal=text.slice(start,end);
   if(!formula.test(literal)||!(/\p{L}/u.test(literal.split(relation)[1]??'')))continue;
   const next=tokens[last+1]?.[0]??'';
   if(end===tokens[last].index!+tokens[last][0].length&&(relation.test(next)||/^[+−×·*/-]|^\d/u.test(next)||/^\p{L}{1,3}$/u.test(stripEnd(next))))continue;
   const prev=tokens[i-1]?.[0]??'';if(/[=≈≠≤≥∝+−×·*/-]$/u.test(prev))continue;
   const ws=owned.slice(i,last+1).map(w=>w!);
   const line=lines.get(ws[0].lineId??'');
   if(!line||duplicateLines.has(line.id)||line.pageIndex!==index||line.source==='native-pdf'||(page.pageId&&line.pageId!==page.pageId)||!block.lineIds.includes(line.id)||ws.some(w=>w.lineId!==line.id||!line.wordIds.includes(w.id)||!currentRasterSymbols(w)?.length))continue;
   const boxes=ws.map(w=>display(w.bbox)),outer=display(block.rect),lb=display(line.bbox);
   if(boxes.some(b=>![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.width<=0||b.height<=0||b.x<outer.x-.1||b.y<outer.y-.1||b.x+b.width>outer.x+outer.width+.1||b.y+b.height>outer.y+outer.height+.1||b.x<lb.x-.1||b.x+b.width>lb.x+lb.width+.1))continue;
   if(boxes.some((b,j)=>j>0&&(b.x<boxes[j-1].x||b.x-boxes[j-1].x-boxes[j-1].width>Math.max(b.height,boxes[j-1].height))))continue;
   // The existing OMML text renderer represents explicit observed vector
   // marks; no glyph or script is synthesized by this inline path.
   spans.push({start,end,atoms:[{type:'text',text:literal}]});i=last;
  }
  return spans.length?{text,spans}:undefined;
 };
}
