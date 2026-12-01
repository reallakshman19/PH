/** Shape-only pagination. The caller supplies measured line extents in points,
 * so this allocator does not guess from character counts or browser zoom. */
export interface FlowMeasuredLine {
  /** Vertical space advanced after drawing this line. */
  advance: number;
  /** Minimum vertical room the line's paint needs before drawing. */
  extent: number;
}

export interface FlowMeasuredBlock {
  kind: 'heading' | 'paragraph' | 'list-item';
  before: number;
  after: number;
  lines: readonly FlowMeasuredLine[];
}

export interface FlowRange {
  blockIndex: number;
  startLine: number;
  endLine: number;
}

export interface FlowFrame {
  ranges: FlowRange[];
}

const EPSILON = .025;

/** First frame can be short; all further blank pages use the admitted slot.
 * Every measured line belongs to precisely one range and frames never own
 * source text. Continuations can be discarded and regenerated. */
export function allocateWriterFlowFrames(
  blocks: readonly FlowMeasuredBlock[],
  firstHeight: number,
  continuationHeight: number,
  maxFrames = 64,
): FlowFrame[] {
  if (![firstHeight, continuationHeight].every(Number.isFinite) || firstHeight < 0 || continuationHeight <= 0
    || !Number.isInteger(maxFrames) || maxFrames < 2) {
    throw new Error('Auto-flow page geometry is invalid.');
  }
  if (blocks.some(b => !b.lines.length || ![b.before, b.after].every(n => Number.isFinite(n) && n >= 0)
    || b.lines.some(l => ![l.advance, l.extent].every(n => Number.isFinite(n) && n > 0)))) {
    throw new Error('Auto-flow text layout is invalid.');
  }

  const frames: FlowFrame[] = [{ ranges: [] }];
  let room = firstHeight;
  let after = 0;
  const next = () => {
    if (frames.length === maxFrames) throw new Error(`Auto-flow exceeds ${maxFrames} pages. Divide the text into shorter documents.`);
    frames.push({ ranges: [] });
    room = continuationHeight;
    after = 0;
  };
  const count = (block: FlowMeasuredBlock, start: number, space: number) => {
    let end = start;
    for (; end < block.lines.length; end += 1) {
      const line = block.lines[end];
      if (space + EPSILON < Math.max(line.advance, line.extent)) break;
      space -= line.advance;
    }
    return { end, space };
  };
  let blockIndex = 0;
  let startLine = 0;
  while (blockIndex < blocks.length) {
    const block = blocks[blockIndex];
    const gap = startLine === 0 ? Math.max(after, block.before) : 0;
    let limit = block.lines.length;
    // Keep a heading intact with up to two following paragraph lines. Only
    // require what actually exists. Do not keep an unbounded heading chain.
    if (block.kind === 'heading' && startLine === 0) {
      const following = blocks[blockIndex + 1];
      const protect = following?.kind === 'paragraph' ? Math.min(2, following.lines.length) : 0;
      const needsGroup = (space: number, topGap: number) => {
        const head = count(block, 0, space - topGap);
        if (head.end !== block.lines.length) return false;
        if (!protect) return true;
        const withNext = count(following, 0, head.space - Math.max(block.after, following.before));
        return withNext.end >= protect;
      };
      if (!needsGroup(room, gap)) {
        if (!needsGroup(continuationHeight, block.before)) {
          throw new Error('A heading and its following text cannot fit on an empty continuation page. Shorten the heading or adjust page setup.');
        }
        next();
        continue;
      }
    }

    const fitted = count(block, startLine, room - gap);
    limit = Math.min(limit, fitted.end);
    // Prefer a paragraph boundary when the whole block fits on a fresh page.
    // A protected first paragraph after a heading must not jump past it.
    const previous = frames.at(-1)!.ranges.at(-1);
    const followsHeading = previous?.blockIndex === blockIndex - 1
      && blocks[previous.blockIndex].kind === 'heading' && block.kind === 'paragraph';
    if (startLine === 0 && limit < block.lines.length && !followsHeading
      && count(block, 0, continuationHeight - block.before).end === block.lines.length
      && (frames.length === 1 || frames.at(-1)!.ranges.length > 0)) {
      next();
      continue;
    }
    if (limit === startLine) {
      if (frames.length > 1 && !frames.at(-1)!.ranges.length) {
        throw new Error('A line is taller than an empty continuation page. Change the font or page setup.');
      }
      next();
      continue;
    }

    frames.at(-1)!.ranges.push({ blockIndex, startLine, endLine: limit });
    room = fitted.space;
    if (limit < block.lines.length) {
      startLine = limit;
      next();
    } else {
      blockIndex += 1;
      startLine = 0;
      after = block.after;
    }
  }
  return frames;
}
