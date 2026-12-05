import { describe, expect, it } from 'vitest';
import { compareFieldReads } from './verifiedTableFieldEvidence';
import { detectRuledTableGrid, interpolateRow, type TableGrid } from './verifiedTableGeometry';
import { sampleVerifiedTableGray } from './verifiedTableSampling';
import { mapVerifiedTableCells } from './verifiedTableRaster';

function makeRuledTable(kind: 'complete' | 'merged' | 'blank') {
  const width = 520;
  const height = 440;
  const gray = new Uint8Array(width * height).fill(252);
  const columns = [17, 143, 331, 502];
  const rows = [12, 91, 218, 325, 421];
  const bend = (x: number) => 20 * (1 - x / width) ** 2;
  const pixel = (x: number, y: number) => { gray[y * width + x] = 25; };

  if (kind !== 'blank') {
    for (const base of rows) {
      for (let x = columns[0]; x <= columns[3]; x++) {
        const y = Math.round(base + bend(x));
        for (let offset = -1; offset <= 1; offset++) pixel(x, y + offset);
      }
    }
    for (const x of columns) {
      for (let y = Math.round(rows[0] + bend(x)); y <= Math.round(rows[4] + bend(x)); y++) {
        if (kind === 'merged' && x === columns[1] && y > rows[1] + bend(x) && y < rows[2] + bend(x)) continue;
        for (let offset = -1; offset <= 1; offset++) pixel(x + offset, y);
      }
    }
  }
  return { gray, width, height, columns, rows, bend };
}

describe('ruled table ownership', () => {
  it('follows the printed curved boundaries', () => {
    const input = makeRuledTable('complete');
    const grid = detectRuledTableGrid(input.gray, input.width, input.height);
    expect(grid?.columns).toHaveLength(4);
    expect(grid?.rows).toHaveLength(5);
    for (const [columnIndex, x] of grid!.columns.entries()) {
      expect(Math.abs(x - input.columns[columnIndex])).toBeLessThanOrEqual(3);
      for (const [rowIndex, row] of grid!.rows.entries()) {
        expect(Math.abs(interpolateRow(row, x) - (input.rows[rowIndex] + input.bend(x)))).toBeLessThan(6);
      }
    }
  });

  it('retains curved grid topology under uneven illumination and deterministic speckles',()=>{
    const input=makeRuledTable('complete');
    for(let y=0;y<input.height;y++)for(let x=0;x<input.width;x++){
      const i=y*input.width+x;
      input.gray[i]=input.gray[i]<100?110+Math.round(25*x/input.width):200+Math.round(50*x/input.width);
      if(input.gray[i]>169&&(x*173+y*233)%997===0)input.gray[i]=145;
    }
    const grid=detectRuledTableGrid(input.gray,input.width,input.height);
    expect(grid?.columns).toHaveLength(4);expect(grid?.rows).toHaveLength(5);
    for(const [i,x] of grid!.columns.entries())expect(Math.abs(x-input.columns[i])).toBeLessThanOrEqual(3);
    expect(mapVerifiedTableCells(grid!,input.width,input.height,input.width,input.height)?.flat()).toHaveLength(12);
  });

  it.each(['blank', 'merged'] as const)('withholds the grid for a %s region', kind => {
    const input = makeRuledTable(kind);
    expect(detectRuledTableGrid(input.gray, input.width, input.height)).toBeUndefined();
  });

  it('maps inset rectangles to the original pixel space with distinct horizontal and vertical scales', () => {
    const grid: TableGrid = {
      columns: [10, 50, 90],
      rows: [
        [{ x: 10, y: 10 }, { x: 90, y: 10 }],
        [{ x: 10, y: 35 }, { x: 90, y: 35 }],
        [{ x: 10, y: 65 }, { x: 90, y: 65 }],
      ],
    };
    const mapped = mapVerifiedTableCells(grid, 100, 80, 200, 240);
    expect(mapped?.map(row => row.map(({ cell }) => [cell.id, cell.sourceRect]))).toEqual([
      [
        ['r1c1', { x: 26, y: 39, width: 68, height: 57 }],
        ['r1c2', { x: 106, y: 39, width: 68, height: 57 }],
      ],
      [
        ['r2c1', { x: 26, y: 114, width: 68, height: 72 }],
        ['r2c2', { x: 106, y: 114, width: 68, height: 72 }],
      ],
    ]);
  });
});

describe('unverified cell evidence', () => {
  const read = (text: string) => ({ text, confidence: 92 });

  it.each([
    ['-6.20 MPa', '6.20 MPa'],
    ['6.20 MPa', '620 MPa'],
    ['4.7E-3 A', '4.7E-8 A'],
    ['2 mPa', '2 MPa'],
  ])('keeps %s different from %s', (first, second) => {
    expect(compareFieldReads(read(first), read(second))).toEqual({
      outcome: 'different', original: read(first), cleaned: read(second),
    });
  });

  it('holds a possible dropped decimal even when two reads agree', () => {
    expect(compareFieldReads(read('62 h'), read('62h'), true).outcome).toBe('punctuation-review');
    expect(compareFieldReads(read('62 h'), read('62h')).outcome).toBe('agreement');
  });
});

describe('table analysis sampling', () => {
  it('interpolates from a scale-wide neighborhood when reducing a raster', () => {
    const gray = Uint8Array.from([
      0, 0, 255, 255,
      0, 0, 255, 255,
      0, 0, 255, 255,
      0, 0, 255, 255,
    ]);
    expect(sampleVerifiedTableGray(gray, 4, 4, 2, 2)).toEqual(Uint8Array.from([36, 219, 36, 219]));
  });
});
