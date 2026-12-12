import type { OcrAffineTransform, OcrBlock, OcrTableBlock, OcrPageResult } from '../types';
import {
  cloneOcrAffineTransform,
  projectRectWithAffineTransform,
} from '../ocrViewportGeometry';

export interface ReadingOrderSortOptions {
  /**
   * Minimum horizontal gap in points to be recognized as a column gutter.
   * Defaults to 12 points.
   */
  minColumnGutterPt?: number;
  /**
   * Vertical tolerance in points to treat two items on roughly the same horizontal baseline.
   * Defaults to 4 points.
   */
  verticalTolerancePt?: number;
  /**
   * Width ratio threshold relative to total page content width to classify a block as spanning
   * (e.g. headers, full-width banners, or footers across columns).
   * Defaults to 0.65 (65% of total content width).
   */
  spanningWidthRatio?: number;
  /**
   * Full page's scale-one PDF.js viewport transform `[a, b, c, d, e, f]` mapping PDF user space
   * to top-origin display space. When provided (or read from OcrPageResult.viewportTransform),
   * blocks are projected for layout comparison while preserving original PDF bounds on return.
   */
  viewportTransform?: OcrAffineTransform;
  /**
   * Coordinate provenance when calling `sortOcrBlocksInReadingOrder` directly.
   */
  geometryProvenance?: OcrPageResult['geometryProvenance'];
  /**
   * Optional recorded page orientation when sorting pre-v2 legacy results without a viewport transform.
   */
  orientationDeg?: number;
}

interface SpatialItem {
  block: OcrBlock | OcrTableBlock;
  x: number;
  y: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

/**
 * Normalizes an OCR block or table block into a spatial geometry item in top-origin display space
 * when `viewportTransform` is provided, without mutating the underlying block's PDF coordinates.
 */
function toSpatialItem(
  block: OcrBlock | OcrTableBlock,
  viewportTransform?: OcrAffineTransform,
): SpatialItem {
  const rawRect = block.rect ?? block.bbox ?? { x: 0, y: 0, width: 0, height: 0 };
  const r = viewportTransform
    ? projectRectWithAffineTransform(rawRect, viewportTransform)
    : rawRect;
  const x = r.x ?? 0;
  const y = r.y ?? 0;
  const width = Math.max(0, r.width ?? 0);
  const height = Math.max(0, r.height ?? 0);
  return {
    block,
    x,
    y,
    width,
    height,
    right: x + width,
    bottom: y + height,
  };
}

/**
 * Sorts blocks within an OCR page into natural human reading order
 * using a hybrid spanning-band and recursive XY-Cut layout decomposition.
 *
 * When a scale-one PDF.js `viewportTransform` is supplied, all four corners of each block
 * are projected into top-origin display coordinates for layout comparison while returning
 * the original block objects and PDF bounds untouched. If PDF-space provenance or rotated
 * legacy geometry lacks a viewport transform, recorded order is preserved safely.
 * Standalone callers supplying display-space boxes without PDF-space provenance keep the
 * original XY-Cut display-space contract.
 */
export function sortOcrBlocksInReadingOrder(
  blocks: (OcrBlock | OcrTableBlock)[],
  options: ReadingOrderSortOptions = {},
): (OcrBlock | OcrTableBlock)[] {
  if (!blocks || blocks.length <= 1) {
    return blocks ? [...blocks] : [];
  }

  const transform = cloneOcrAffineTransform(options.viewportTransform);
  const orientationDeg = options.orientationDeg ?? 0;
  if (
    !transform
    && (options.geometryProvenance === 'pdf-user-space-v2' || orientationDeg !== 0)
  ) {
    return [...blocks];
  }

  const items = blocks.map((block) => toSpatialItem(block, transform));
  const minGutter = Math.max(4, options.minColumnGutterPt ?? 12);
  const vTolerance = Math.max(1, options.verticalTolerancePt ?? 4);
  const spanningRatio = Math.max(0.4, Math.min(0.95, options.spanningWidthRatio ?? 0.65));

  const sortedItems = sortSpatialItems(items, minGutter, vTolerance, spanningRatio);
  return sortedItems.map((item) => item.block);
}

/**
 * Convenience helper to sort all blocks within an OcrPageResult in reading order.
 */
export function sortPageBlocksInReadingOrder(
  page: OcrPageResult,
  options: ReadingOrderSortOptions = {},
): OcrPageResult {
  if (page.structureReadingOrder || !page.blocks || page.blocks.length <= 1) {
    return page;
  }

  return {
    ...page,
    blocks: sortOcrBlocksInReadingOrder(page.blocks, {
      ...options,
      viewportTransform: options.viewportTransform ?? page.viewportTransform,
      geometryProvenance: options.geometryProvenance ?? page.geometryProvenance,
      orientationDeg: options.orientationDeg ?? page.orientationDeg,
    }),
  };
}

function quantizePt(value: number): number {
  return Math.round(value * 1000);
}

function compareSpatialYThenX(a: SpatialItem, b: SpatialItem): number {
  return (
    (quantizePt(a.y) - quantizePt(b.y))
    || (quantizePt(a.x) - quantizePt(b.x))
    || (quantizePt(a.width) - quantizePt(b.width))
    || (quantizePt(a.height) - quantizePt(b.height))
    || a.block.id.localeCompare(b.block.id)
  );
}

function compareSpatialXThenY(a: SpatialItem, b: SpatialItem): number {
  return (
    (quantizePt(a.x) - quantizePt(b.x))
    || (quantizePt(a.y) - quantizePt(b.y))
    || (quantizePt(a.width) - quantizePt(b.width))
    || (quantizePt(a.height) - quantizePt(b.height))
    || a.block.id.localeCompare(b.block.id)
  );
}

/**
 * Permutation-invariant replacement for intransitive `Math.abs(a.y - b.y) > vTolerance` comparators:
 * clusters items top-to-bottom within `vTolerance` of the row anchor and sorts each row left-to-right.
 */
function sortByRowBaselineThenX(
  items: SpatialItem[],
  vTolerance: number,
): SpatialItem[] {
  if (items.length <= 1) return [...items];

  const orderedByY = [...items].sort(compareSpatialYThenX);
  const result: SpatialItem[] = [];
  let rowAnchorY = orderedByY[0]!.y;
  let currentRow: SpatialItem[] = [orderedByY[0]!];

  for (let i = 1; i < orderedByY.length; i += 1) {
    const item = orderedByY[i]!;
    if (item.y - rowAnchorY <= vTolerance + 1e-4) {
      currentRow.push(item);
    } else {
      result.push(...currentRow.sort(compareSpatialXThenY));
      currentRow = [item];
      rowAnchorY = item.y;
    }
  }
  result.push(...currentRow.sort(compareSpatialXThenY));
  return result;
}

/**
 * High-level spatial sorting:
 * 1. Partitions items into horizontal bands separated by spanning blocks (headers/footers/banners).
 * 2. Recursively decomposes multi-column body bands into columns and rows.
 */

/** A persistent body gutter can survive a short running header/footer that
 * crosses it. Require simultaneous, broad prose on both sides and reject
 * a crossing body object. Complex bands stay with the existing XY-cut. */
function edgeSeparatedColumnGroups(items:SpatialItem[],minGutter:number,vTolerance:number,spanningRatio:number,allowUnobstructed=false){
 if(items.length<6)return;
 const minX=Math.min(...items.map(i=>i.x)),maxX=Math.max(...items.map(i=>i.right)),width=maxX-minX;
 if(!Number.isFinite(width)||width<=0)return;
 const broad=items.filter(i=>['paragraph','heading','caption','list'].includes(i.block.type)&&i.width>=width/4&&i.width<=width*spanningRatio);
 if(broad.length<6)return;
 const starts=broad.map(i=>i.x).sort((a,b)=>a-b);
 let split=0,gap=0;
 for(let i=1;i<starts.length;i++){const d=starts[i]-starts[i-1];if(d>gap){gap=d;split=i;}}
 if(gap<minGutter||split<3||starts.length-split<3)return;
 const cut=starts[split]-minGutter;
 const left=items.filter(i=>i.right<=cut);
 const right=items.filter(i=>i.right>cut&&i.x>=cut);
 const crossing=items.filter(i=>i.x<cut&&i.right>cut);
 if(!crossing.length&&!allowUnobstructed)return; // Existing XY-cut already orders unobstructed gutters.
 const wideLeft=broad.filter(i=>i.right<=cut),wideRight=broad.filter(i=>i.right>cut&&i.x>=cut);
 if(wideLeft.length<3||wideRight.length<3||!left.length||!right.length)return;
 if(Math.min(...right.map(i=>i.x))-Math.max(...left.map(i=>i.right))<minGutter)return;
 const top=Math.min(...wideLeft.map(i=>i.y),...wideRight.map(i=>i.y));
 const bottom=Math.max(...wideLeft.map(i=>i.bottom),...wideRight.map(i=>i.bottom));
 const overlapTop=Math.max(Math.min(...wideLeft.map(i=>i.y)),Math.min(...wideRight.map(i=>i.y)));
 const overlapBottom=Math.min(Math.max(...wideLeft.map(i=>i.bottom)),Math.max(...wideRight.map(i=>i.bottom)));
 if(overlapBottom-overlapTop<minGutter)return;
 if([wideLeft,wideRight].some(group=>group.filter(i=>i.bottom>overlapTop&&i.y<overlapBottom).length<3))return;
 if(crossing.some(i=>i.bottom>top+vTolerance&&i.y<bottom-vTolerance))return;
 const before=crossing.filter(i=>i.bottom<=top+vTolerance),after=crossing.filter(i=>!before.includes(i));
 if(after.some(i=>i.y<bottom-vTolerance))return;
 const leading=[...before,...left.filter(i=>i.bottom<=top-vTolerance),...right.filter(i=>i.bottom<=top-vTolerance)];
 const trailing=[...after,...left.filter(i=>i.y>=bottom+vTolerance),...right.filter(i=>i.y>=bottom+vTolerance)];
 const edges=new Set([...leading,...trailing]);
 // Preserve more complex multi-lane arrangements inside either side.
 return {before:sortByRowBaselineThenX(leading,vTolerance),left:sortByRowBaselineThenX(left.filter(i=>!edges.has(i)),vTolerance),right:sortByRowBaselineThenX(right.filter(i=>!edges.has(i)),vTolerance),after:sortByRowBaselineThenX(trailing,vTolerance)};
}

function edgeSeparatedColumns(items:SpatialItem[],minGutter:number,vTolerance:number,spanningRatio:number){
 const g=edgeSeparatedColumnGroups(items,minGutter,vTolerance,spanningRatio);
 return g?[...g.before,...g.left,...g.right,...g.after]:undefined;
}

/** Measured source lanes for consumers of the existing shared reading-order kernel. */
export function measureEdgeSeparatedColumns(page:OcrPageResult){
 const transform=cloneOcrAffineTransform(page.viewportTransform);
 if(!transform||page.geometryProvenance!=='pdf-user-space-v2')return;
 return edgeSeparatedColumnGroups(page.blocks.map(b=>toSpatialItem(b,transform)),12,4,.65);
}

/** Source consumers can measure the same persistent gutter without requiring
 * a crossing header. Reading-order behavior itself remains unchanged. */
export function measureBodyColumnGroups(page:OcrPageResult){
 const transform=cloneOcrAffineTransform(page.viewportTransform);
 if(!transform||page.geometryProvenance!=='pdf-user-space-v2')return;
 return edgeSeparatedColumnGroups(page.blocks.map(b=>toSpatialItem(b,transform)),12,4,.65,true);
}

/** Recheck the final native paragraph geometry after physical line grouping.
 * Undefined means there is no sufficient evidence to change recorded order. */
export function sortEdgeSeparatedPageBlocks(blocks:(OcrBlock|OcrTableBlock)[],options:ReadingOrderSortOptions={}):(OcrBlock|OcrTableBlock)[]|undefined{
 const transform=cloneOcrAffineTransform(options.viewportTransform);
 if(!transform&&(options.geometryProvenance==='pdf-user-space-v2'||(options.orientationDeg??0)!==0))return;
 return edgeSeparatedColumns(blocks.map(b=>toSpatialItem(b,transform)),Math.max(4,options.minColumnGutterPt??12),Math.max(1,options.verticalTolerancePt??4),Math.max(.4,Math.min(.95,options.spanningWidthRatio??.65)))?.map(i=>i.block);
}

function sortSpatialItems(
  items: SpatialItem[],
  minGutter: number,
  vTolerance: number,
  spanningRatio: number,
): SpatialItem[] {
  if (items.length <= 1) return items;
  const persistent=edgeSeparatedColumns(items,minGutter,vTolerance,spanningRatio);
  if(persistent)return persistent;

  const minX = Math.min(...items.map((i) => i.x));
  const maxX = Math.max(...items.map((i) => i.right));
  const totalWidth = maxX - minX;

  if (totalWidth <= 0) {
    return [...items].sort(compareSpatialYThenX);
  }

  // Detect spanning blocks (items whose width covers >= spanningRatio of the total content width)
  const isSpanning = (item: SpatialItem) => item.width >= spanningRatio * totalWidth;
  const hasSpanningBlocks = items.some(isSpanning);

  if (!hasSpanningBlocks) {
    return recursiveXyCut(items, minGutter, vTolerance);
  }

  // Group into sequential vertical bands (spanning items vs multi-column clusters)
  const bands = partitionBySpanningBands(items, isSpanning, vTolerance);
  const result: SpatialItem[] = [];

  for (const band of bands) {
    if (band.length === 1 || band.every(isSpanning)) {
      result.push(...sortByRowBaselineThenX(band, vTolerance));
    } else {
      result.push(...recursiveXyCut(band, minGutter, vTolerance));
    }
  }

  return result;
}

/**
 * Partitions items by Y position into alternating spanning bands and column bands.
 */
function partitionBySpanningBands(
  items: SpatialItem[],
  isSpanning: (item: SpatialItem) => boolean,
  vTolerance: number,
): SpatialItem[][] {
  const sorted = [...items].sort(compareSpatialYThenX);
  const bands: SpatialItem[][] = [];
  let currentBand: SpatialItem[] = [];
  let currentIsSpanning: boolean | null = null;
  let bandBottom = 0;

  for (const item of sorted) {
    const spanning = isSpanning(item);

    if (currentBand.length === 0) {
      currentBand = [item];
      currentIsSpanning = spanning;
      bandBottom = item.bottom;
      continue;
    }

    // If transition from spanning to non-spanning or vice-versa, or significant vertical gap
    const typeChanged = spanning !== currentIsSpanning;
    const verticalGap = item.y > bandBottom + vTolerance;

    if (typeChanged || (currentIsSpanning && verticalGap)) {
      bands.push(currentBand);
      currentBand = [item];
      currentIsSpanning = spanning;
      bandBottom = item.bottom;
    } else {
      currentBand.push(item);
      if (item.bottom > bandBottom) {
        bandBottom = item.bottom;
      }
    }
  }

  if (currentBand.length > 0) {
    bands.push(currentBand);
  }

  return bands;
}

/**
 * Recursive XY-Cut for multi-column regions:
 * 1. Checks for vertical cuts (column gutters).
 * 2. If vertical cuts divide items into columns, sort each column top-to-bottom.
 * 3. If no vertical cuts, check horizontal cuts.
 * 4. Base case: sort by Y, then X.
 */
function recursiveXyCut(
  items: SpatialItem[],
  minGutter: number,
  vTolerance: number,
): SpatialItem[] {
  if (items.length <= 1) {
    return items;
  }

  // 1. Try vertical cut (column detection) first
  const verticalColumns = findVerticalPartitions(items, minGutter);
  if (verticalColumns.length > 1) {
    const result: SpatialItem[] = [];
    for (const col of verticalColumns) {
      result.push(...recursiveXyCut(col, minGutter, vTolerance));
    }
    return result;
  }

  // 2. If no vertical gutter divides all items, try horizontal cuts
  const horizontalSlices = findHorizontalPartitions(items, vTolerance);
  if (horizontalSlices.length > 1) {
    const result: SpatialItem[] = [];
    for (const slice of horizontalSlices) {
      result.push(...recursiveXyCut(slice, minGutter, vTolerance));
    }
    return result;
  }

  // 3. Base case: No further cuts possible. Sort by Y (top-to-bottom), then X (left-to-right).
  return sortByRowBaselineThenX(items, vTolerance);
}

/**
 * Finds horizontal whitespace cuts across all items.
 */
function findHorizontalPartitions(
  items: SpatialItem[],
  vTolerance: number,
): SpatialItem[][] {
  if (items.length <= 1) return [items];

  const sorted = [...items].sort(compareSpatialYThenX);
  const partitions: SpatialItem[][] = [];
  let currentPartition: SpatialItem[] = [sorted[0]];
  let maxBottom = sorted[0].bottom;

  for (let i = 1; i < sorted.length; i++) {
    const item = sorted[i];
    if (item.y > maxBottom + vTolerance) {
      partitions.push(currentPartition);
      currentPartition = [item];
      maxBottom = item.bottom;
    } else {
      currentPartition.push(item);
      if (item.bottom > maxBottom) {
        maxBottom = item.bottom;
      }
    }
  }

  if (currentPartition.length > 0) {
    partitions.push(currentPartition);
  }

  return partitions;
}

/**
 * Finds vertical whitespace gutters across items.
 */
function findVerticalPartitions(
  items: SpatialItem[],
  minGutter: number,
): SpatialItem[][] {
  if (items.length <= 1) return [items];

  const sorted = [...items].sort(compareSpatialXThenY);
  const partitions: SpatialItem[][] = [];
  let currentPartition: SpatialItem[] = [sorted[0]];
  let maxRight = sorted[0].right;

  for (let i = 1; i < sorted.length; i++) {
    const item = sorted[i];
    if (item.x >= maxRight + minGutter) {
      partitions.push(currentPartition);
      currentPartition = [item];
      maxRight = item.right;
    } else {
      currentPartition.push(item);
      if (item.right > maxRight) {
        maxRight = item.right;
      }
    }
  }

  if (currentPartition.length > 0) {
    partitions.push(currentPartition);
  }

  return partitions;
}
