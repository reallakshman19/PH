import type {OcrLine,OcrTableBlock,OcrWord} from '../types';
/** Positive contrast evidence for ordinary independent prose: separate OCR
 * line ownership, sentence-shaped text in both lanes and large physical
 * paragraph spacing. This applies only to speculative whitespace tables,
 * never to measured ruled topology or compact key/value recognition. */
export function independentSentenceLanes(table:OcrTableBlock,lines:readonly OcrLine[],words:readonly OcrWord[]):boolean{
 const rows=table.rows??[];
 if(rows.length<4||rows.some(row=>row.cells.length!==2)||!lines.length)return false;
 const byWord=new Map<string,Set<string>>();
 for(const line of lines)for(const id of line.wordIds){const owners=byWord.get(id)??new Set<string>();owners.add(line.id);byWord.set(id,owners);}
 const sentence=(text:string)=>text.trim().split(/\s+/).length>=4&&/[.!?]$/u.test(text.trim())&&/\p{L}/u.test(text);
 const owners=new Set<string>();let bodyRows=0;
 for(const row of rows.slice(1)){
  if(!row.cells.every(cell=>sentence(cell.text)))return false;
  for(const cell of row.cells){
   const box=cell.bbox;
   const members=words.filter(w=>{
    const x=w.bbox.x+w.bbox.width/2,y=w.bbox.y+w.bbox.height/2;
    return x>=box.x-.05&&x<=box.x+box.width+.05&&y>=box.y-.05&&y<=box.y+box.height+.05;
   });
   if(!members.length)return false;
   const lineIds=new Set(members.flatMap(w=>[...(byWord.get(w.id)??[])]));
   if(lineIds.size!==1||members.some(w=>byWord.get(w.id)?.size!==1))return false;
   const id=[...lineIds][0];if(owners.has(id))return false;owners.add(id);
  }
  bodyRows++;
 }
 const bands=rows.map(row=>({center:row.cells.reduce((n,c)=>n+c.bbox.y+c.bbox.height/2,0)/2,height:Math.max(...row.cells.map(c=>c.bbox.height))}));
 const body=bands.slice(1);const pitch=body.slice(1).map((b,i)=>Math.abs(b.center-body[i].center));
 return bodyRows>=3&&pitch.every((d,i)=>d>=2.4*Math.max(body[i].height,body[i+1].height));
}
