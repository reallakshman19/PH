import type { OcrAffineTransform, OcrAnyBlock, OcrLine, OcrWord,OcrTableBlock } from '../types';
import { detectOcrTables } from '../tables/ocrTableDetector';
import { unionBoundingBoxes } from '../search/ocrSearchIndexEngine';
import {measureRasterRegions} from './rasterRegionModel';
import {createRasterProseTableConflict} from './rasterProseOwnership';
import { detectOcrEquationCandidates } from './ocrEquationCandidates';

export function structureRecognizedOcrPage(input: {
  pageIndex: number;
  width: number;
  height: number;
  words: OcrWord[];
  lines: OcrLine[];
  blocks?: OcrAnyBlock[];
  detectTables: boolean;
  ruledTables?:OcrTableBlock[];
  minTableRows?: number;
  coordinateOrigin?: 'top-left' | 'bottom-left';
  viewportTransform?: OcrAffineTransform;
}): OcrAnyBlock[] {
  const ruled=input.detectTables?input.ruledTables??[]:[];
  const ruledIds=new Set(ruled.flatMap(t=>t.wordIds??[]));
  // Unassigned words within a measured ruled frame remain ordinary OCR
  // readings, not a second overlapping inferred table or equation.
  const residualInFrame=new Set(input.words.filter(w=>w.pageIndex===input.pageIndex&&!ruledIds.has(w.id)&&ruled.some(t=>{
    const b=t.bbox??t.rect,x=w.bbox.x+w.bbox.width/2,y=w.bbox.y+w.bbox.height/2;
    return x>=b.x&&x<=b.x+b.width&&y>=b.y&&y<=b.y+b.height;
  })).map(w=>w.id));
  const inferred = input.detectTables ? detectOcrTables({
    words: input.words.filter(w=>!ruledIds.has(w.id)&&!residualInFrame.has(w.id)), lines: input.lines, pageWidth: input.width, pageHeight: input.height,
    pageIndex: input.pageIndex, coordinateOrigin: input.coordinateOrigin, minRows: input.minTableRows, viewportTransform:input.viewportTransform,
  }) : [];
  const proseConflict=createRasterProseTableConflict({...input,blocks:input.blocks??[]});
  const regions=measureRasterRegions({pageIndex:input.pageIndex,pageNumber:input.pageIndex+1,status:'success',pageType:'scanned',geometryProvenance:'pdf-user-space-v2',width:input.width,height:input.height,viewportTransform:input.viewportTransform,words:input.words,lines:input.lines,blocks:[...(input.blocks??[]),...ruled]});
  const tables=[...ruled,...inferred.filter(table=>!regions?.conflict(table)&&!proseConflict(table))];
  const tableWordIds = new Set(tables.flatMap(({ wordIds }) => wordIds ?? []));
  const equations = detectOcrEquationCandidates({
    pageIndex: input.pageIndex, words: input.words, lines: input.lines, tableWordIds:new Set([...tableWordIds,...residualInFrame]),
    orientation: input.coordinateOrigin,
    viewportTransform: input.viewportTransform,
  });
  const claimed = new Set([...tableWordIds, ...equations.flatMap(({ wordIds }) => wordIds ?? [])]);
  const sourceBlocks = input.blocks ?? [];
  if (!claimed.size) return [...sourceBlocks, ...equations, ...tables];

  const wordsById = new Map(input.words.filter(word=>word.pageIndex===input.pageIndex).map((word) => [word.id, word]));
  const linesById = new Map(input.lines.map((line) => [line.id, line]));
  const prose = sourceBlocks.flatMap((block) => {
    if (!block.wordIds?.some((id) => claimed.has(id))) return [block];
    // A table can interrupt an OCR paragraph. Keep residual runs separate;
    // linking a partially claimed engine line duplicates its table readings.
    const groups:string[][]=[];let group:string[]=[];
    for(const id of block.wordIds){if(claimed.has(id)){if(group.length)groups.push(group);group=[];}else group.push(id);}
    if(group.length)groups.push(group);
    return groups.map((wordIds,index)=>{
      const owned=new Set(wordIds);
      const lineIds=(block.lineIds??[]).filter(id=>{const line=linesById.get(id);return !!line&&line.pageIndex===input.pageIndex&&line.wordIds.length>0&&line.wordIds.every(wordId=>owned.has(wordId));});
      const retained=wordIds.flatMap(id=>wordsById.get(id)??[]);
      const text=retained.map(word=>word.text).filter(Boolean).join(' ');
      const rect=retained.length===1?{...retained[0].bbox}:retained.length?unionBoundingBoxes(retained.map(word=>word.bbox)):block.rect;
      return {...block,id:index===0?block.id:block.id+':residual:'+index,wordIds,lineIds,text,rect,bbox:rect,nativeTextRuns:undefined};
    });
  });
  return [...prose, ...equations, ...tables];
}
