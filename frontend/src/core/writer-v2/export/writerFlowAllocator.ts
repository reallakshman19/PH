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
  return allocate(blocks, [firstHeight], continuationHeight, maxFrames).frames;
}

/** Real PDF slots are finite; reserve space only in the approved rectangles. */
export function allocateApprovedWriterFlowFrames(blocks: readonly FlowMeasuredBlock[], heights: readonly number[]) {
  return allocate(blocks, heights, undefined, 64);
}

function allocate(blocks: readonly FlowMeasuredBlock[], heights: readonly number[], continuationHeight: number | undefined, maxFrames: number) {
  const [firstHeight] = heights;
  if (!heights.length || heights.length > maxFrames || heights.some(h => !Number.isFinite(h) || h < 0)
    || (continuationHeight !== undefined && (!Number.isFinite(continuationHeight) || continuationHeight <= 0))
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
  const nextHeight = () => heights[frames.length] ?? continuationHeight;
  const next = () => {
    const height = nextHeight();
    if (height === undefined) return false;
    if (frames.length === maxFrames) throw new Error(`Auto-flow exceeds ${maxFrames} pages. Divide the text into shorter documents.`);
    frames.push({ ranges: [] });
    room = height;
    after = 0;
    return true;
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
        if (continuationHeight !== undefined && !needsGroup(continuationHeight, block.before)) {
          throw new Error('A heading and its following text cannot fit on an empty continuation page. Shorten the heading or adjust page setup.');
        }
        const headingTooTallForRemainingFrames = continuationHeight === undefined
          && count(block, 0, room - gap).end < block.lines.length
          && heights.slice(frames.length).every(height => count(block, 0, height - block.before).end < block.lines.length);
        // A pasted block may use heading style for many pages. Split only if
        // the complete heading cannot physically fit in any remaining box.
        if (!headingTooTallForRemainingFrames) {
          if (!next()) break;
          continue;
        }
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
      && nextHeight() !== undefined && count(block, 0, nextHeight()! - block.before).end === block.lines.length
      && (frames.length === 1 || frames.at(-1)!.ranges.length > 0)) {
      if (!next()) break;
      continue;
    }
    if (limit === startLine) {
      if (continuationHeight !== undefined && frames.length > 1 && !frames.at(-1)!.ranges.length) {
        throw new Error('A line is taller than an empty continuation page. Change the font or page setup.');
      }
      if (!next()) break;
      continue;
    }

    frames.at(-1)!.ranges.push({ blockIndex, startLine, endLine: limit });
    room = fitted.space;
    if (limit < block.lines.length) {
      startLine = limit;
      if (!next()) break;
    } else {
      blockIndex += 1;
      startLine = 0;
      after = block.after;
    }
  }
  return { frames, remainingLines: blockIndex === blocks.length ? 0 :
    blocks.slice(blockIndex).reduce((sum, block) => sum + block.lines.length, -startLine) };
}
