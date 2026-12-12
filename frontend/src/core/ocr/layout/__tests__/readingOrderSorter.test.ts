import { describe, it, expect } from 'vitest';
import {
  sortOcrBlocksInReadingOrder,
  sortPageBlocksInReadingOrder,
  sortEdgeSeparatedPageBlocks,
} from '../readingOrderSorter';
import type { OcrAffineTransform, OcrBlock, OcrPageResult, OcrTableBlock } from '../../types';

function createBlock(id: string, x: number, y: number, width: number, height: number, text?: string): OcrBlock {
  return {
    id,
    type: 'paragraph',
    rect: { x, y, width, height },
    bbox: { x, y, width, height },
    text: text ?? id,
  };
}

describe('readingOrderSorter', () => {
  it('handles empty and single-block inputs gracefully', () => {
    expect(sortOcrBlocksInReadingOrder([])).toEqual([]);
    const single = [createBlock('b1', 50, 50, 200, 20)];
    expect(sortOcrBlocksInReadingOrder(single)).toEqual(single);
  });

  it('preserves single-column top-to-bottom ordering', () => {
    const b1 = createBlock('p1', 50, 50, 400, 30);
    const b2 = createBlock('p2', 50, 100, 400, 40);
    const b3 = createBlock('p3', 50, 160, 400, 30);

    const shuffled = [b2, b3, b1];
    const sorted = sortOcrBlocksInReadingOrder(shuffled);
    expect(sorted.map((b) => b.id)).toEqual(['p1', 'p2', 'p3']);
  });

  it('correctly sorts 2-column documents without horizontal interleaving', () => {
    // Column 1 (x: 50 to 250)
    const c1_top = createBlock('c1_top', 50, 100, 200, 50);
    const c1_bottom = createBlock('c1_bottom', 50, 170, 200, 50);

    // Column 2 (x: 300 to 500)
    const c2_top = createBlock('c2_top', 300, 100, 200, 50);
    const c2_bottom = createBlock('c2_bottom', 300, 170, 200, 50);

    // Naive Y-sort would produce c1_top, c2_top, c1_bottom, c2_bottom
    // Reading order sort must read entire Column 1 first, then Column 2
    const input = [c2_bottom, c1_top, c2_top, c1_bottom];
    const sorted = sortOcrBlocksInReadingOrder(input, { minColumnGutterPt: 15 });

    expect(sorted.map((b) => b.id)).toEqual(['c1_top', 'c1_bottom', 'c2_top', 'c2_bottom']);
  });

  it('handles full-width header above 2-column content and full-width footer below', () => {
    const header = createBlock('header', 50, 20, 500, 40);
    const col1_1 = createBlock('c1_1', 50, 100, 220, 60);
    const col1_2 = createBlock('c1_2', 50, 180, 220, 60);
    const col2_1 = createBlock('c2_1', 320, 100, 220, 60);
    const col2_2 = createBlock('c2_2', 320, 180, 220, 60);
    const footer = createBlock('footer', 50, 280, 500, 30);

    const input = [col2_2, footer, col1_2, header, col2_1, col1_1];
    const sorted = sortOcrBlocksInReadingOrder(input);

    expect(sorted.map((b) => b.id)).toEqual([
      'header',
      'c1_1',
      'c1_2',
      'c2_1',
      'c2_2',
      'footer',
    ]);
  });

  it('correctly sorts 3-column layout left-to-right across columns', () => {
    const c1 = createBlock('c1', 50, 100, 100, 100);
    const c2 = createBlock('c2', 200, 100, 100, 100);
    const c3 = createBlock('c3', 350, 100, 100, 100);

    const input = [c3, c1, c2];
    const sorted = sortOcrBlocksInReadingOrder(input, { minColumnGutterPt: 10 });
    expect(sorted.map((b) => b.id)).toEqual(['c1', 'c2', 'c3']);
  });

  it('sorts page blocks using sortPageBlocksInReadingOrder helper', () => {
    const page: OcrPageResult = {
      status: 'complete',
      pageIndex: 0,
      pageNumber: 1,
      width: 612,
      height: 792,
      blocks: [
        createBlock('b_right', 320, 100, 200, 50),
        createBlock('b_left', 50, 100, 200, 50),
      ],
    };

    const sortedPage = sortPageBlocksInReadingOrder(page);
    expect(sortedPage.blocks?.map((b) => b.id)).toEqual(['b_left', 'b_right']);
  });

  it('orders multi-column spanning layouts correctly across 0, 90, 180, and 270 degree rotations with displaced CropBox while preserving PDF bounds, cells, words, lines, and IDs', () => {
    // Displaced CropBox [70, 100, 540, 720] => unrotated width 470, height 620.
    // Display point (dx, dy) in rotated space maps from scale=1 PDF point (x, y) via viewportTransform.
    const cropLeft = 70;
    const cropBottom = 100;
    const cropWidth = 470;
    const cropHeight = 620;

    const toPdfRect = (
      rotation: 0 | 90 | 180 | 270,
      dx: number,
      dy: number,
      dw: number,
      dh: number,
    ) => {
      const corners: Array<[number, number]> = [
        [dx, dy],
        [dx + dw, dy],
        [dx, dy + dh],
        [dx + dw, dy + dh],
      ];
      const pdfCorners = corners.map(([cx, cy]) => {
        if (rotation === 0) {
          return [cropLeft + cx, cropBottom + (cropHeight - cy)] as const;
        }
        if (rotation === 90) {
          return [cropLeft + cy, cropBottom + cx] as const;
        }
        if (rotation === 180) {
          return [cropLeft + (cropWidth - cx), cropBottom + cy] as const;
        }
        return [cropLeft + (cropWidth - cy), cropBottom + (cropHeight - cx)] as const;
      });
      const xs = pdfCorners.map((p) => p[0]);
      const ys = pdfCorners.map((p) => p[1]);
      return {
        x: Math.min(...xs),
        y: Math.min(...ys),
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys),
      };
    };

    const transforms: Record<0 | 90 | 180 | 270, OcrAffineTransform> = {
      0: [1, 0, 0, -1, -cropLeft, cropBottom + cropHeight],
      90: [0, 1, 1, 0, -cropBottom, -cropLeft],
      180: [-1, 0, 0, 1, cropLeft + cropWidth, -cropBottom],
      270: [0, -1, -1, 0, cropBottom + cropHeight, cropLeft + cropWidth],
    };

    const displaySize: Record<0 | 90 | 180 | 270, { width: number; height: number }> = {
      0: { width: cropWidth, height: cropHeight },
      90: { width: cropHeight, height: cropWidth },
      180: { width: cropWidth, height: cropHeight },
      270: { width: cropHeight, height: cropWidth },
    };

    for (const rotation of [0, 90, 180, 270] as const) {
      const headingRect = toPdfRect(rotation, 40, 20, 390, 40);
      const col1TopRect = toPdfRect(rotation, 40, 80, 180, 110);
      const tableRect = toPdfRect(rotation, 40, 210, 180, 90);
      const col2TopRect = toPdfRect(rotation, 250, 80, 180, 110);
      const col2BottomRect = toPdfRect(rotation, 250, 210, 180, 90);
      const footerRect = toPdfRect(rotation, 40, 330, 390, 30);

      const tableBlock: OcrTableBlock = {
        id: `tbl-${rotation}`,
        type: 'table',
        rect: tableRect,
        rows: [
          {
            id: 'r0',
            cells: [
              { id: 'c0', text: 'ColA', confidence: 0.99, bbox: { ...tableRect, width: tableRect.width / 2 } },
              { id: 'c1', text: 'ColB', confidence: 0.99, bbox: { ...tableRect, x: tableRect.x + tableRect.width / 2, width: tableRect.width / 2 } },
            ],
          },
        ],
      };

      const makePara = (id: string, text: string, rect: typeof headingRect, blockType: OcrBlock['type'] = 'paragraph'): OcrBlock => ({
        id,
        type: blockType,
        text,
        rect,
        bbox: rect,
        wordIds: [`${id}-w1`],
        lineIds: [`${id}-l1`],
      });

      const canonicalBlocks: OcrBlock[] = [
        makePara(`heading-${rotation}`, 'Spanning Heading', headingRect, 'heading'),
        makePara(`col1-top-${rotation}`, 'Left Column Top', col1TopRect),
        tableBlock,
        makePara(`col2-top-${rotation}`, 'Right Column Top', col2TopRect),
        makePara(`col2-bottom-${rotation}`, 'Right Column Bottom', col2BottomRect),
        makePara(`footer-${rotation}`, 'Spanning Footer', footerRect, 'paragraph'),
      ];

      const scrambled = [
        canonicalBlocks[5]!,
        canonicalBlocks[3]!,
        canonicalBlocks[2]!,
        canonicalBlocks[0]!,
        canonicalBlocks[4]!,
        canonicalBlocks[1]!,
      ];

      const snapshotBefore = new Map(
        canonicalBlocks.map((b) => [b.id, JSON.stringify(b)]),
      );

      const page: OcrPageResult = {
        status: 'complete',
        pageIndex: 0,
        pageNumber: 1,
        width: displaySize[rotation].width,
        height: displaySize[rotation].height,
        orientationDeg: rotation,
        geometryProvenance: 'pdf-user-space-v2',
        viewportTransform: transforms[rotation],
        blocks: scrambled,
      };

      const sortedPage = sortPageBlocksInReadingOrder(page);
      expect(sortedPage.blocks.map((b) => b.id)).toEqual([
        `heading-${rotation}`,
        `col1-top-${rotation}`,
        `tbl-${rotation}`,
        `col2-top-${rotation}`,
        `col2-bottom-${rotation}`,
        `footer-${rotation}`,
      ]);

      for (const sortedBlock of sortedPage.blocks) {
        expect(JSON.stringify(sortedBlock)).toBe(snapshotBefore.get(sortedBlock.id));
      }
    }
  });

  it('uses the full-page viewportTransform cleanly for cropped PDF-space blocks and preserves recorded order when legacy PDF transform is missing', () => {
    const fullPageTransform: OcrAffineTransform = [1, 0, 0, -1, -70, 720];
    // Cropped region in PDF coords: top paragraph at higher PDF y (580), bottom paragraph at lower PDF y (430)
    const cropTop = createBlock('crop-top', 120, 580, 180, 40, 'Top cropped block');
    const cropBottom = createBlock('crop-bottom', 120, 430, 180, 40, 'Bottom cropped block');

    const sortedCropped = sortOcrBlocksInReadingOrder([cropBottom, cropTop], {
      geometryProvenance: 'pdf-user-space-v2',
      viewportTransform: fullPageTransform,
    });
    expect(sortedCropped.map((b) => b.id)).toEqual(['crop-top', 'crop-bottom']);
    expect(sortedCropped[0]!.rect).toEqual({ x: 120, y: 580, width: 180, height: 40 });

    // Legacy pdf-user-space-v2 without viewportTransform: preserve recorded order instead of upside-down sorting
    const legacyFirst = createBlock('legacy-first', 120, 580, 180, 40, 'First recorded');
    legacyFirst.type = 'paragraph';
    const legacySecond = createBlock('legacy-second', 120, 430, 180, 40, 'Second recorded');
    legacySecond.type = 'paragraph';
    const legacyPage: OcrPageResult = {
      status: 'complete',
      pageIndex: 0,
      pageNumber: 1,
      width: 470,
      height: 620,
      geometryProvenance: 'pdf-user-space-v2',
      blocks: [legacyFirst, legacySecond],
    };
    const sortedLegacy = sortPageBlocksInReadingOrder(legacyPage);
    expect(sortedLegacy.blocks.map((b) => b.id)).toEqual(['legacy-first', 'legacy-second']);

    // Nonzero orientationDeg without viewportTransform is also ambiguous: preserve recorded order
    const rotatedAmbiguous: OcrPageResult = {
      status: 'complete',
      pageIndex: 0,
      pageNumber: 1,
      width: 620,
      height: 470,
      orientationDeg: 90,
      blocks: [legacyFirst, legacySecond],
    };
    expect(sortPageBlocksInReadingOrder(rotatedAmbiguous).blocks.map((b) => b.id)).toEqual([
      'legacy-first',
      'legacy-second',
    ]);
  });

  it('produces identical permutation-invariant reading order even when vertically equal blocks have sub-0.001pt ULP noise', () => {
    const blocks: OcrBlock[] = [
      createBlock('blk-wide', 54.0, 288.40000000002453, 314, 39.59999999999775, 'Wide block'),
      createBlock('blk-narrow', 54.8, 302.8000000000237, 167.2, 25.199999999998568, 'Narrow block'),
      createBlock('blk-below', 54.0, 240.0, 280, 20.0, 'Below block'),
    ];
    const opts = {
      geometryProvenance: 'pdf-user-space-v2' as const,
      viewportTransform: [1, 0, 0, -1, 0, 720] as const,
    };

    const forwardOrder = sortOcrBlocksInReadingOrder(blocks, opts).map((b) => b.id);
    const reverseOrder = sortOcrBlocksInReadingOrder([...blocks].reverse(), opts).map((b) => b.id);
    expect(reverseOrder).toEqual(forwardOrder);
    expect(forwardOrder).toEqual(['blk-wide', 'blk-narrow', 'blk-below']);
  });
});

describe('body gutter independent of short crossing edge furniture',()=>{
 const left=[0,1,2,3].map(i=>createBlock('L'+i,48,100+i*35,236,20));
 const right=[0,1,2,3].map(i=>createBlock('R'+i,308,90+i*35,237,20));
 const header=createBlock('H',48,25,253,9),footer=createBlock('F',156,300,284,11);
 const source=[header,...left,...right,footer],expected=source.map(b=>b.id);
 it('CF1 short crossing edge bands retain complete column order',()=>expect(sortOcrBlocksInReadingOrder([...source].reverse()).map(b=>b.id)).toEqual(expected));
 it('CF2 crossing body table is not classified as edge furniture',()=>expect(sortEdgeSeparatedPageBlocks([...source,{...createBlock('T',48,140,497,20),type:'table'}])).toBeUndefined());
 it('CF3 distinct nonoverlapping vertical ranges cannot establish columns',()=>expect(sortEdgeSeparatedPageBlocks([header,...left,...right.map(b=>({...b,rect:{...b.rect,y:b.rect.y+500}})),footer])).toBeUndefined());
 it('CF4 missing PDF transform preserves recorded order',()=>expect(sortEdgeSeparatedPageBlocks(source,{geometryProvenance:'pdf-user-space-v2'})).toBeUndefined());
 it('CF5 source PDF transform projects lanes without changing source bounds',()=>{const pdf=source.map(b=>({...b,rect:{...b.rect,y:792-b.rect.y-b.rect.height}}));expect(sortEdgeSeparatedPageBlocks(pdf,{geometryProvenance:'pdf-user-space-v2',viewportTransform:[1,0,0,-1,0,792]})?.map(b=>b.id)).toEqual(expected);});
 it('GF1 no source object or geometry mutation',()=>{const before=JSON.stringify(source);expect(sortOcrBlocksInReadingOrder(source)).toEqual(source);expect(JSON.stringify(source)).toBe(before);});
 it('GF2 ordinary single column stays on established order',()=>expect(sortEdgeSeparatedPageBlocks(left)).toBeUndefined());
});
