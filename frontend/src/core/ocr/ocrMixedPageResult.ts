import { assignImageRegionOwners } from './layout/imageRegionOwnership';
import { recoverSuppressedGrid } from './recoverSuppressedGrid';
import { equivalentMixedTableOwners } from './ocrMixedTableOwnership';
import { hasVerifiedImageSupplement } from './ocrImageSupplementEvidence';
import { calculateLevenshteinDistance, unionBoundingBoxes } from './search/ocrSearchIndexEngine';
import { sortOcrBlocksInReadingOrder } from './layout/readingOrderSorter';
import { resolveOcrSourcePageIndex } from './ocrPageSourceIndex';
import { normalizeOcrText, type OcrAnyBlock, type OcrPageResult, type OcrWord, type PdfRect } from './types';

function overlap(a: PdfRect, b: PdfRect): number {
  return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
}

function isSamePlacement(ocr: OcrWord, native: OcrWord): boolean {
  const a = ocr.bbox;
  const b = native.bbox;
  const minArea = Math.min(a.width * a.height, b.width * b.height);
  if (minArea <= 0) return false;
  const intersection = overlap(a, b) / minArea;
  // Exact text alone is not enough: the same tag may legitimately be printed
  // twice. For OCR misreads require strong overlap and similar spans on both axes.
  const scanned = normalizeOcrText(ocr.text);
  const embedded = normalizeOcrText(native.text);
  return scanned === embedded
    ? intersection >= 0.35
    : intersection >= 0.72
      && scanned.length >= 4 && embedded.length >= 4
      && calculateLevenshteinDistance(scanned, embedded) <= 1
      && Math.min(a.width, b.width) / Math.max(a.width, b.width) >= 0.65
      && Math.min(a.height, b.height) / Math.max(a.height, b.height) >= 0.65;
}

export function mergeMixedOcrPage(native: OcrPageResult, raster?: OcrPageResult): OcrPageResult {
  const foreignRaster = !!raster && (
    resolveOcrSourcePageIndex(native, 0) !== resolveOcrSourcePageIndex(raster, 0)
    || (!!native.pageId && !!raster.pageId && native.pageId !== raster.pageId));
  const scan = !foreignRaster && raster?.geometryProvenance === 'pdf-user-space-v2' ? raster : undefined;
  const nativeWords = (native.words ?? []).map((word) => ({ ...word, source: 'native-pdf' as const }));
  const nativeLines = (native.lines ?? []).map((line) => ({ ...line, source: 'native-pdf' as const }));
  // Fixed-size spatial buckets avoid N×M matching on dense drawing sheets.
  const step = 48;
  const buckets = new Map<string, OcrWord[]>();
  const keys = (r: PdfRect) => {
    const x0 = Math.floor(r.x / step), x1 = Math.floor((r.x + r.width) / step);
    const y0 = Math.floor(r.y / step), y1 = Math.floor((r.y + r.height) / step);
    if (![x0, x1, y0, y1].every(Number.isSafeInteger) || (x1 - x0 + 1) * (y1 - y0 + 1) > 256) return [];
    const result: string[] = [];
    for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) result.push(`${x}:${y}`);
    return result;
  };
  const oversized: OcrWord[] = [];
  for (const word of nativeWords) {
    const wordKeys = keys(word.bbox);
    if (!wordKeys.length) oversized.push(word);
    for (const key of wordKeys) {
      const bucket = buckets.get(key);
      if (bucket) bucket.push(word);
      else buckets.set(key, [word]);
    }
  }
  const recovery=recoverSuppressedGrid(native,scan);
  const duplicateTables=native.geometryProvenance==='pdf-user-space-v2'?equivalentMixedTableOwners(recovery.blocks,scan?.blocks??[]):new Set<OcrAnyBlock>();
  for(const block of recovery.consumed)duplicateTables.add(block);
  const duplicateBlockIds=new Set([...duplicateTables].map(b=>b.id));
  const scanOwners=new Map<string,Set<string>>();
  const addOwner=(wordId:string,blockId:string)=>{const owners=scanOwners.get(wordId)??new Set<string>();owners.add(blockId);scanOwners.set(wordId,owners);};
  for(const b of scan?.blocks??[])for(const id of b.wordIds??[])addOwner(id,b.id);
  for(const w of scan?.words??[])if(w.blockId)addOwner(w.id,w.blockId);
  const retainedTableWords=new Set((scan?.blocks??[]).flatMap(b=>b.type==='table'&&!duplicateTables.has(b)?(b.rows??[]).flatMap(row=>row.cells.flatMap(cell=>cell.wordIds??cell.sourceRunIds??[])):[]));
  const suppressed: OcrWord[] = [];
  const conflictingReadings = new Set<string>();
  const localizedConflicts = new Map<string, Set<string>>();
  const words = (scan?.words ?? []).filter((word) => {
    const owners=scanOwners.get(word.id);
    if(recovery.recoveredWords.has(word.id)||retainedTableWords.has(word.id))return true;
    if(owners?.size&&[...owners].every(id=>duplicateBlockIds.has(id))){suppressed.push(word);return false;}
    const wordKeys = keys(word.bbox);
    const candidates = wordKeys.length
      ? new Set([...oversized, ...wordKeys.flatMap((key) => buckets.get(key) ?? [])])
      : nativeWords;
    const matches=[...candidates].filter(item=>isSamePlacement(word,item));
    const exact=matches.filter(item=>item.text.normalize('NFC')===word.text.normalize('NFC'));
    // Never assign an alternative to an arbitrary owner when overlapping native
    // layers compete. Keep the raster reading editable rather than suppress it.
    const match=exact.length===1?exact[0]:exact.length===0&&matches.length===1?matches[0]:undefined;
    if (!match) return true;
    if (word.text !== match.text) {
      conflictingReadings.add('Overlapping OCR alternative: '+word.text+' (native: '+match.text+')');
      const readings = localizedConflicts.get(match.id) ?? new Set<string>();
      readings.add(word.text); localizedConflicts.set(match.id, readings);
    }
    suppressed.push(word);
    return false;
  });

  const restoredWords=words.map(word=>recovery.recoveredWords.has(word.id)?{...word,blockId:recovery.recoveredWords.get(word.id)}:word);
  const wordsById = new Map(restoredWords.map((word) => [word.id, word]));
  const suppressedIds = new Set(suppressed.map((word) => word.id));
  const lines = (scan?.lines ?? []).flatMap((line) => {
    if (!line.wordIds.some((id) => suppressedIds.has(id))) return [line];
    const retained = line.wordIds.flatMap((id) => wordsById.get(id) ?? []);
    if (!retained.length) return [];
    const bbox = unionBoundingBoxes(retained.map((word) => word.bbox));
    return [{ ...line, bbox, rect: bbox, text: retained.map((word) => word.text).join(' '), wordIds: retained.map((word) => word.id) }];
  });
  const recoveredLineIds=new Map<string,string[]>();
  const projectedLines=lines.map(line=>{
    if(!line.wordIds.length)return line;
    const owner=recovery.recoveredWords.get(line.wordIds[0]);
    if(!owner||!line.wordIds.every(id=>recovery.recoveredWords.get(id)===owner))return line;
    const ids=recoveredLineIds.get(owner)??[];ids.push(line.id);recoveredLineIds.set(owner,ids);
    return {...line,blockId:owner};
  });
  const recoveredBlocks=recovery.blocks.map(block=>recoveredLineIds.has(block.id)?{...block,lineIds:[...new Set([...(block.lineIds??[]),...recoveredLineIds.get(block.id)!])]}:block);
  const linesById = new Map(projectedLines.map((line) => [line.id, line]));
  const wordsByBlock=new Map<string,OcrWord[]>();
  for(const word of restoredWords)if(word.blockId){const owned=wordsByBlock.get(word.blockId);if(owned)owned.push(word);else wordsByBlock.set(word.blockId,[word]);}
  const affectedLineIds = new Set(suppressed.flatMap((word) => word.lineId ?? []));
  const affectedBlockIds = new Set(suppressed.flatMap((word) => word.blockId ?? []));
  const blocks = (scan?.blocks ?? []).flatMap((block) => {
    if(duplicateTables.has(block))return [];
    if (block.type === 'table') {
      // Table cells are the structured source. Page-level word overlaps
      // cannot establish ownership of a cell or replace its original text.
      return [{
        ...block,
        wordIds: block.wordIds?.filter((id) => wordsById.has(id)),
        lineIds: block.lineIds?.filter((id) => linesById.has(id)),
        rows:block.rows?.map(row=>({...row,cells:row.cells.map(cell=>({...cell,
          ...(cell.wordIds?{wordIds:cell.wordIds.filter(id=>wordsById.has(id))}:{}),
          ...(cell.sourceRunIds?{sourceRunIds:cell.sourceRunIds.filter(id=>wordsById.has(id))}:{})
        }))})),
      }];
    }
    if (!affectedBlockIds.has(block.id) && !block.lineIds?.some((id) => affectedLineIds.has(id))&&!block.wordIds?.some(id=>suppressedIds.has(id))) return [block];
    const keptLines = (block.lineIds ?? []).flatMap((id) => linesById.get(id) ?? []);
    const keptWords = [...new Map([...(block.wordIds??[]).flatMap(id=>wordsById.get(id)??[]),...(wordsByBlock.get(block.id)??[])].map(w=>[w.id,w])).values()];
    if (!keptLines.length && !keptWords.length) return [];
    const boxes=keptLines.length?keptLines.map(line=>line.bbox):keptWords.map(word=>word.bbox);
    const bbox=boxes.length===1?{...boxes[0]}:unionBoundingBoxes(boxes);
    return [{
      ...block, bbox, rect: bbox,
      text: keptLines.length ? keptLines.map((line) => line.text).join('\n') : keptWords.map((word) => word.text).join(' '),
      lineIds: keptLines.map((line) => line.id),
      wordIds: keptWords.map((word) => word.id),nativeTextRuns:undefined,
    }];
  });

  const ownedBlocks=hasVerifiedImageSupplement(native)?assignImageRegionOwners(blocks,native.sourceImageRegions??[]):blocks;
  const successful=scan?.status==='success'||scan?.status==='complete';
  const emptySupplement=successful&&hasVerifiedImageSupplement(native)&&
    scan?.diagnostics?.some(d=>d.code==='OCR_MIXED_IMAGE_NO_TEXT')&&
    !scan.diagnostics.some(d=>d.level==='error')&&!scan.unlocatedText?.some(text=>text.trim());
  const incomplete = !successful || ((scan?.words?.length??0)===0&&!emptySupplement);
  return {
    ...native,
    pageType: 'mixed',
    status: incomplete ? 'partial' : 'success',
    words: [...nativeWords, ...restoredWords],
    ...((scan?.unlocatedText?.length || conflictingReadings.size) ? {
      unlocatedText: [...new Set([...(native.unlocatedText??[]), ...(scan?.unlocatedText??[]), ...conflictingReadings])],
    } : {}),
    lines: [...nativeLines, ...projectedLines],
    blocks: native.structureReadingOrder?sortOcrBlocksInReadingOrder([...recoveredBlocks,...ownedBlocks],{viewportTransform:native.viewportTransform,geometryProvenance:native.geometryProvenance}):[...recoveredBlocks, ...ownedBlocks],
    diagnostics: [
      ...(native.diagnostics ?? []),
      ...(scan?.diagnostics ?? []),
      ...recovery.cellIds.map(targetId=>({level:'warning' as const,code:'OCR_NATIVE_RENDER_DISAGREEMENT' as const,pageIndex:native.pageIndex,targetId,message:'Suppressed native cell reading recovered from the matching rendered raster grid. Verify the OCR reading against source.'})),
      ...Array.from(localizedConflicts, ([targetId, readings]) => ({
        level: 'warning' as const, code: 'OCR_ENGINEERING_LITERAL_REVIEW' as const,
        pageIndex: native.pageIndex, targetId,
        message: 'Source-overlapping raster alternatives: ' + [...readings].join(' | ')
          + '. Native reading retained; compare with the visible source before correction.',
      })),
      ...(foreignRaster ? [{
        level: 'warning' as const, code: 'OCR_MIXED_SCAN_INCOMPLETE' as const,
        message: 'Raster result belongs to a different physical page; native page retained, OCR needs source review.',
        pageIndex: native.pageIndex,
      }] : []),
      ...(incomplete ? [{
        level: 'warning' as const,
        code: 'OCR_MIXED_SCAN_INCOMPLETE' as const,
        message: 'Native PDF text was retained, but OCR on the image content is incomplete.',
        pageIndex: native.pageIndex,
      }] : []),
    ],
  };
}
