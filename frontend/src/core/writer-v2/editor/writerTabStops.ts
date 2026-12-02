export const WRITER_TAB_STOPS_PROPERTY = '--writer-tab-stops';
export const WRITER_DEFAULT_TAB_INTERVAL = 36;

export type WriterTabAlignment = 'left' | 'center' | 'right' | 'decimal' | 'bar' | 'clear' | 'num';
export type WriterTabLeader = 'none' | 'dot' | 'hyphen' | 'underscore' | 'middleDot';
export interface WriterTabStop {
  position: number;
  alignment: WriterTabAlignment;
  leader: WriterTabLeader;
}

const alignments = new Map<string, WriterTabAlignment>(
  Object.entries({left:'left', start:'left', right:'right', end:'right', center:'center', decimal:'decimal',
    bar:'bar', clear:'clear', list:'num', num:'num'}),
);
const leaders = new Map<string, WriterTabLeader>(
  Object.entries({none:'none', dot:'dot', dotted:'dot', dash:'hyphen', dashed:'hyphen', hyphen:'hyphen',
    heavy:'underscore', underscore:'underscore', solid:'underscore', middledot:'middleDot'}),
);

export function parseWriterTabStops(value: string | undefined, length: (input: string) => number | undefined): WriterTabStop[] | undefined {
  if (!value || value.length > 4096) return;
  const byPosition = new Map<number, WriterTabStop>();
  let alignment: WriterTabAlignment | undefined;
  let leader: WriterTabLeader | undefined;
  let count = 0;
  for (const token of value.trim().toLowerCase().split(/[\s,]+/)) {
    if (alignments.has(token) && alignment === undefined) alignment = alignments.get(token);
    else if (leaders.has(token) && leader === undefined) leader = leaders.get(token);
    else {
      const size = length(token);
      if (size === undefined || ++count > 64) return;
      const position = Math.round(size * 20) / 20;
      byPosition.set(position, { position, alignment: alignment ?? 'left', leader: leader ?? 'none' });
      alignment = leader = undefined;
    }
  }
  if (alignment !== undefined || leader !== undefined || !byPosition.size) return;
  return [...byPosition.values()].sort((a, b) => a.position - b.position);
}

export function serializeWriterTabStops(stops: WriterTabStop[]): string {
  return stops.map(({ position, alignment, leader }) => `${alignment} ${leader} ${position}px`).join(', ');
}

// Decimal fields without a visible separator align at the end of their first
// numeric value. For free text without a number, align at the field's end.
export function writerDecimalAnchor(text: string): number {
  const number = /\d+(?:[.,]\d+)?/.exec(text);
  if (!number) return text.length;
  const decimal = number[0].search(/[.,]/);
  return number.index + (decimal < 0 ? number[0].length : decimal);
}

export function resolveWriterTab(
  stops: WriterTabStop[], cursor: number, rightEdge: number,
  field: { width: number; decimal: number }, interval = WRITER_DEFAULT_TAB_INTERVAL,
): { advance: number; leader: WriterTabLeader } {
  const epsilon = 0.025;
  const stop = stops.find(s => s.alignment !== 'bar' && s.alignment !== 'clear' && s.position > cursor + epsilon);
  if (stop && stop.position <= rightEdge) {
    const back = stop.alignment === 'right' ? field.width
      : stop.alignment === 'center' ? field.width / 2 : stop.alignment === 'decimal' ? field.decimal : 0;
    return { advance: Math.max(0, stop.position - back - cursor), leader: stop.leader };
  }
  let next = (Math.floor((cursor + epsilon) / interval) + 1) * interval;
  while (stops.some(s => s.alignment === 'clear' && Math.abs(next - s.position) < epsilon)) next += interval;
  return { advance: next <= rightEdge ? Math.max(0, next - cursor) : 0, leader: 'none' };
}
