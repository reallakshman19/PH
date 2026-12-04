import type {OcrPageResult} from '../ocr/types';
import {projectRectWithAffineTransform} from '../ocr/ocrViewportGeometry';
import type {AffineMatrix2D} from '../cad-geometry/types';
import type {SceneRect} from '../cad-geometry/sourceScene';
import {frameForRect,type CadContent} from './cadContent';

const inside=(b:SceneRect,r:SceneRect)=>b.width>0&&b.height>0&&b.x>=r.x-1e-6&&b.y>=r.y-1e-6&&b.x+b.width<=r.x+r.width+1e-6&&b.y+b.height<=r.y+r.height+1e-6;
/** Consume existing corrected OCR output only. No recognition, reflow or guessed geometry. */
export function contentFromOcrPage(page:OcrPageResult,fingerprint:string,transform:AffineMatrix2D,region:SceneRect):CadContent[]{
  if(page.geometryProvenance!=='pdf-user-space-v2')return [];
  const result:CadContent[]=[];
  const tables:SceneRect[]=[];
  const source=(targetId:string,kind:'ocr'|'native-pdf'='ocr')=>({documentFingerprint:fingerprint,pageNumber:page.pageNumber,targetId,kind});
  for(const b of page.blocks){
    if(b.type!=='table'||!b.rows?.length)continue;
    const box=projectRectWithAffineTransform(b.bbox??b.rect,transform);
    if(!inside(box,region))continue;
    const cells=b.rows.flatMap(r=>r.cells).map(c=>{
      const r=projectRectWithAffineTransform(c.bbox,transform);
      return {id:c.id,text:c.text,rect:{...r,x:r.x-box.x,y:r.y-box.y},rowSpan:c.rowSpan,colSpan:c.colSpan};
    }).filter(c=>c.rect.width>0&&c.rect.height>0);
    if(!cells.length)continue;
    tables.push(box);
    result.push({...frameForRect(box),kind:'table',cells,source:source(b.id)});
  }
  // Use canonical lines/words, not all blocks plus words: no duplicate table/text paint.
  const rows=page.lines?.length?page.lines:page.words??[];
  for(const row of rows){
    const box=projectRectWithAffineTransform(row.bbox,transform);
    if(!row.text.trim()||!inside(box,region)||tables.some(t=>inside(box,t)))continue;
    result.push({...frameForRect(box),kind:'text',text:row.text,source:source(row.id,row.source==='native-pdf'?'native-pdf':'ocr')});
  }
  return result;
}
