import { describe, expect, it } from 'vitest';
import type { OcrWord } from '../../types';
import { detectOcrTables, validateRectangularOcrTable } from '../ocrTableDetector';

function makeWord(text: string, x: number, y: number, width: number, height: number, confidence = 95): OcrWord {
  return {
    id: `word-${text}-${x}-${y}`,
    pageIndex: 0,
    text,
    normalizedText: text.toLowerCase(),
    confidence,
    bbox: { x, y, width, height },
  };
}

describe('ocrTableDetector', () => {
  it('detects a 3x3 structured table from aligned words', () => {
    // 3 rows at y=100, y=130, y=160
    // 3 columns at x=50, x=150, x=250
    const words: OcrWord[] = [
      // Row 1 (Headers)
      makeWord('ITEM', 50, 100, 30, 15),
      makeWord('QTY', 150, 100, 25, 15),
      makeWord('PRICE', 250, 100, 35, 15),

      // Row 2
      makeWord('VALVE', 50, 130, 40, 15),
      makeWord('10', 150, 130, 15, 15),
      makeWord('$100', 250, 130, 30, 15),

      // Row 3
      makeWord('PUMP', 50, 160, 35, 15),
      makeWord('2', 150, 160, 10, 15),
      makeWord('$500', 250, 160, 30, 15),
    ];

    const tables = detectOcrTables({
      words,
      lines: [],
      pageWidth: 600,
      pageHeight: 800,
      pageIndex: 0,
      coordinateOrigin: 'top-left',
    });

    expect(tables).toHaveLength(1);
    const table = tables[0];
    expect(table.type).toBe('table');
    expect(table.rows).toHaveLength(3);

    // Row 1
    expect(table.rows[0].cells[0].text).toBe('ITEM');
    expect(table.rows[0].cells[1].text).toBe('QTY');
    expect(table.rows[0].cells[2].text).toBe('PRICE');

    // Row 2
    expect(table.rows[1].cells[0].text).toBe('VALVE');
    expect(table.rows[1].cells[1].text).toBe('10');
    expect(table.rows[1].cells[2].text).toBe('$100');

    // Row 3
    expect(table.rows[2].cells[0].text).toBe('PUMP');
    expect(table.rows[2].cells[1].text).toBe('2');
    expect(table.rows[2].cells[2].text).toBe('$500');
  });

  it('detects equipment schedule table with multi-word cells', () => {
    const words: OcrWord[] = [
      // Header
      makeWord('TAG', 40, 50, 25, 12),
      makeWord('DESCRIPTION', 120, 50, 70, 12),
      makeWord('RATING', 260, 50, 45, 12),

      // Row 1
      makeWord('V-101', 40, 75, 30, 12),
      makeWord('BALL', 120, 75, 30, 12),
      makeWord('VALVE', 155, 75, 35, 12),
      makeWord('10', 260, 75, 15, 12),
      makeWord('BAR', 280, 75, 25, 12),

      // Row 2
      makeWord('P-201', 40, 100, 30, 12),
      makeWord('CENTRIFUGAL', 120, 100, 75, 12),
      makeWord('PUMP', 200, 100, 30, 12),
      makeWord('25', 260, 100, 15, 12),
      makeWord('KW', 280, 100, 20, 12),
    ].map(word=>({...word,pageIndex:1}));

    const tables = detectOcrTables({
      words,
      lines: [],
      pageWidth: 500,
      pageHeight: 700,
      pageIndex: 1,
      coordinateOrigin: 'top-left',
    });

    expect(tables).toHaveLength(1);
    const table = tables[0];
    expect(table.rows).toHaveLength(3);

    // Multi-word concatenation in cells
    expect(table.rows[1].cells[1].text).toBe('BALL VALVE');
    expect(table.rows[1].cells[2].text).toBe('10 BAR');
    expect(table.rows[2].cells[1].text).toBe('CENTRIFUGAL PUMP');
    expect(table.rows[2].cells[2].text).toBe('25 KW');
    // The detector must not launder physical page-zero readings into page one.
    const foreign=words.map(word=>({...word,pageIndex:0}));
    expect(detectOcrTables({words:foreign,pageWidth:500,pageHeight:700,pageIndex:1,coordinateOrigin:'top-left'})).toEqual([]);
    const mixed=detectOcrTables({words:[...words,...foreign.map(word=>({...word,id:'foreign-'+word.id,text:'WRONG'}))],pageWidth:500,pageHeight:700,pageIndex:1,coordinateOrigin:'top-left'});
    expect(mixed).toHaveLength(1);expect(mixed[0].rows).toEqual(table.rows);
  });

  it('handles empty cells gracefully in sparse tables', () => {
    const words: OcrWord[] = [
      // Row 1
      makeWord('COL1', 50, 100, 30, 15),
      makeWord('COL2', 150, 100, 30, 15),
      makeWord('COL3', 250, 100, 30, 15),

      // Row 2 (COL2 is empty)
      makeWord('VAL1', 50, 130, 30, 15),
      makeWord('VAL3', 250, 130, 30, 15),
    ];

    const tables = detectOcrTables({
      words,
      lines: [],
      pageWidth: 600,
      pageHeight: 800,
      coordinateOrigin: 'top-left',
    });

    expect(tables).toHaveLength(1);
    const table = tables[0];
    expect(table.rows).toHaveLength(2);
    expect(table.rows[1].cells[0].text).toBe('VAL1');
    expect(table.rows[1].cells[1].text).toBe(''); // Empty cell
    expect(table.rows[1].cells[2].text).toBe('VAL3');
  });

  it('rejects regular single-column paragraph text without false positives', () => {
    // Standard paragraph: words with non-aligned column boundaries
    const words: OcrWord[] = [
      makeWord('This', 50, 100, 25, 12),
      makeWord('is', 80, 100, 12, 12),
      makeWord('a', 97, 100, 8, 12),
      makeWord('standard', 110, 100, 45, 12),
      makeWord('paragraph', 160, 100, 50, 12),

      makeWord('with', 50, 120, 25, 12),
      makeWord('normal', 80, 120, 35, 12),
      makeWord('running', 120, 120, 40, 12),
      makeWord('prose', 165, 120, 30, 12),
      makeWord('text.', 200, 120, 25, 12),
    ];

    const tables = detectOcrTables({
      words,
      lines: [],
      pageWidth: 600,
      pageHeight: 800,
      coordinateOrigin: 'top-left',
    });

    expect(tables).toHaveLength(0);
  });

  it('detects table with standard PDF bottom-left coordinates (decreasing Y reading order)', () => {
    // In PDF user space:
    // Header is at y=500
    // Row 2 is at y=460
    // Row 3 is at y=420
    const words: OcrWord[] = [
      makeWord('TAG', 50, 500, 30, 15),
      makeWord('NAME', 150, 500, 35, 15),

      makeWord('V1', 50, 460, 20, 15),
      makeWord('INLET', 150, 460, 40, 15),

      makeWord('V2', 50, 420, 20, 15),
      makeWord('OUTLET', 150, 420, 45, 15),
    ];

    const tables = detectOcrTables({
      words,
      lines: [],
      pageWidth: 600,
      pageHeight: 800,
      coordinateOrigin: 'bottom-left',
    });

    expect(tables).toHaveLength(1);
    const table = tables[0];
    expect(table.rows).toHaveLength(3);

    // Reading order from top to bottom
    expect(table.rows[0].cells[0].text).toBe('TAG');
    expect(table.rows[0].cells[1].text).toBe('NAME');
    expect(table.rows[1].cells[0].text).toBe('V1');
    expect(table.rows[1].cells[1].text).toBe('INLET');
    expect(table.rows[2].cells[0].text).toBe('V2');
    expect(table.rows[2].cells[1].text).toBe('OUTLET');
  });

  it('rejects one-row and speculative 2-column wrapped prose tables in validation and detection', () => {
    const oneRowResult = validateRectangularOcrTable({
      id: 't-one-row',
      type: 'table',
      rect: { x: 20, y: 20, width: 300, height: 25 },
      rows: [
        {
          id: 'r1',
          cells: [
            { id: 'c1', text: 'Kepler', confidence: 0.9, bbox: { x: 20, y: 20, width: 100, height: 25 } },
            { id: 'c2', text: 'T^2 ∝ r^3', confidence: 0.9, bbox: { x: 180, y: 20, width: 100, height: 25 } },
          ],
        },
      ],
    });
    expect(oneRowResult.valid).toBe(false);
    expect(oneRowResult.isOneRowOrMixedContent).toBe(true);

    // Wrapped two-column prose words accidentally aligned by a horizontal gap
    const speculativeProseWords: OcrWord[] = [
      makeWord('Consider', 40, 100, 45, 12),
      makeWord('a', 90, 100, 8, 12),
      makeWord('uniform', 102, 100, 40, 12),
      makeWord('spherical', 146, 100, 45, 12),
      makeWord('shell', 230, 100, 25, 12),
      makeWord('of', 260, 100, 12, 12),
      makeWord('constant', 276, 100, 45, 12),
      makeWord('surface', 325, 100, 40, 12),

      makeWord('density', 40, 120, 40, 12),
      makeWord('attracting', 85, 120, 50, 12),
      makeWord('an', 140, 120, 15, 12),
      makeWord('external', 160, 120, 40, 12),
      makeWord('particle', 230, 120, 45, 12),
      makeWord('outside', 280, 120, 40, 12),
      makeWord('its', 325, 120, 15, 12),
      makeWord('boundary.', 345, 120, 45, 12),
    ];

    const rejected = detectOcrTables({
      words: speculativeProseWords,
      lines: [],
      pageWidth: 500,
      pageHeight: 700,
      coordinateOrigin: 'top-left',
    });
    expect(rejected).toHaveLength(0);
  });
});


describe('raster table evidence custody and fractional confidence',()=>{
 const grid=()=>['TAG','PRESSURE','TEMP','P001','001.50','200','P002','-12.5','125'].map((s,i)=>makeWord(s,50+(i%3)*100,100+Math.floor(i/3)*30,35,15,.82));
 const detect=(words:OcrWord[])=>detectOcrTables({words,pageWidth:600,pageHeight:800,coordinateOrigin:'top-left'});
 it('CF: signed value preserves fractional uncertainty rather than rounding to a perfect score',()=>{const words=grid();words[7].confidence=.51;const table=detect(words)[0];expect(table.rows[2].cells[1]).toMatchObject({text:'-12.5',confidence:.51});expect(table.confidence).toBeLessThan(.82);});
 it('CF: duplicate physical word cannot claim either conflicting cell',()=>{const words=grid();const bad={...words[7],text:'12.5',bbox:{...words[7].bbox,x:250}};const tables=detect([...words,bad]);expect(tables.flatMap(t=>t.wordIds??[])).not.toContain(bad.id);});
 it('CF: invalid geometry never claims a table word',()=>{const words=grid();const id=words[7].id;words[7].bbox.width=0;expect(detect(words).flatMap(t=>t.wordIds??[])).not.toContain(id);});
 it('GF: legacy percentage is normalized, not published as a fraction above one',()=>{const words=grid().map(w=>({...w,confidence:95}));expect(detect(words)[0].rows[1].cells[1].confidence).toBeCloseTo(.95);});
 it('GF: empty sparse cell retains zero confidence and no fabricated value',()=>{const words=grid().filter(w=>w.text!=='001.50');expect(detect(words)[0].rows[1].cells[1]).toMatchObject({text:'',confidence:0,wordIds:[]});});
});
