import { describe, expect, it } from 'vitest';
import { detectRuledTableGrid, interpolateRow, linkQuestionAnchors, type ChoiceAnchor, type DraftRect } from './ocrStructuredGeometry';

function grid(kind: 'complete' | 'merged' | 'blank') {
  const width = 520, height = 440, gray = new Uint8Array(width * height).fill(252);
  const columns = [17, 143, 331, 502];
  const rows = [12, 91, 218, 325, 421];
  const bend = (x: number) => 20 * (1 - x / width) ** 2;
  const pixel = (x: number, y: number) => { gray[y * width + x] = 25; };
  if (kind === 'blank') return { gray, width, height, columns, rows, bend };
  for (const base of rows) for (let x = 17; x <= 502; x++) {
    const y = Math.round(base + bend(x));
    for (let n = -1; n <= 1; n++) pixel(x, y + n);
  }
  for (const x of columns) for (let y = Math.round(rows[0] + bend(x)); y <= Math.round(rows.at(-1)! + bend(x)); y++) {
    if (kind === 'merged' && x === 143 && y > rows[1] + bend(x) && y < rows[2] + bend(x)) continue;
    for (let n = -1; n <= 1; n++) pixel(x + n, y);
  }
  return { gray, width, height, columns, rows, bend };
}

describe('structure anchored to source ink', () => {
  it('traces every printed curved row without flattening its cells', () => {
    const g = grid('complete');
    const result = detectRuledTableGrid(g.gray, g.width, g.height)!;
    expect(result.columns).toHaveLength(4);
    expect(result.rows).toHaveLength(5);
    for (const [i,col] of result.columns.entries()) {
      expect(Math.abs(col - g.columns[i])).toBeLessThanOrEqual(3);
      for (const [j,row] of result.rows.entries()) {
        expect(Math.abs(interpolateRow(row,col) - (g.rows[j] + g.bend(col)))).toBeLessThan(6);
      }
    }
  });
  it('does not invent rows from a blank photo or split across a merged cell', () => {
    for (const k of ['blank','merged'] as const) {
      const g = grid(k);
      expect(detectRuledTableGrid(g.gray,g.width,g.height)).toBeUndefined();
    }
  });
});

const box = (x: number, y: number): DraftRect => ({ x, y, width: 14, height: 13 });
const numbers = [42,43,44,45].map((n,i) => ({ text: n+'.', box: box(8,25 + i*130), confidence: 90 }));
function options(q: number): ChoiceAnchor[] {
  return (['a','b','c','d'] as const).map((label,lane) => ({ label, lane, confidence: 87, box: box(47+lane*200,84+q*130+lane*4) }));
}

describe('explicit numbered question association', () => {
  it('attaches only a unique full sequence and does not leak later options into the earlier question', () => {
    const marks = [0,1,2,3].flatMap(options);
    const recognized = linkQuestionAnchors(numbers, marks, 525);
    expect(recognized.map(q => [q.number.n, q.complete])).toEqual([[42,true],[43,true],[44,true],[45,true]]);
    expect(recognized[2].options).toEqual(options(2));
  });
  it('withholds duplicate/missing labels, even when the other three look correct', () => {
    const marks = [0,1,2,3].flatMap(options).filter(o => o !== undefined);
    const missing = marks.filter(o => o.label !== 'c' || o.box.y < 350 || o.box.y >= 440);
    const found = linkQuestionAnchors(numbers,[...missing,{ ...options(1)[0], box:box(50,241) }],525);
    expect(found.map(q => q.complete)).toEqual([true,false,false,true]);
    expect(found[1].options).toEqual([]);
  });
  it('does not fill a missing printed question number or bridge into a later chain', () => {
    const found=linkQuestionAnchors(numbers.filter(x => x.text !== '43.'),[0,1,2,3].flatMap(options),525);
    expect(found).toEqual([]);
    const ambiguous=linkQuestionAnchors([...numbers,...numbers.map(x=>({...x,text:(Number.parseInt(x.text)+10)+'.'}))],[0,1,2,3].flatMap(options),525);
    expect(ambiguous).toEqual([]);
  });
});

it('preserves disjoint independently supported sequences without assigning choices across a missing number', () => {
  const anchors = [42,43,44,46,47,48].map((n,i) => ({ text:n+'.', box:box(5,25+i*130), confidence:91 }));
  const linked = linkQuestionAnchors(anchors,[0,1,2,3,4,5].flatMap(options),785);
  expect(linked.map(q=>[q.number.n,q.complete])).toEqual([[42,true],[43,true],[44,false],[46,true],[47,true],[48,true]]);
});
