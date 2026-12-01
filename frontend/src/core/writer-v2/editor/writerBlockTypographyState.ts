import { $getState, $setState, createState, type ElementNode } from 'lexical';
import { normalizedBlockTypography, WRITER_TYPOGRAPHY_STATE_KEY } from './writerParagraphTypography';

const state = createState(WRITER_TYPOGRAPHY_STATE_KEY, {
  parse: input => typeof input === 'string' ? serializeBlockTypography(input) : '',
});

function serializeBlockTypography(input: string): string {
  return [...normalizedBlockTypography(input)].map(([key, value]) => `${key}: ${value}`).join('; ');
}

export function $setWriterBlockTypography(node: ElementNode, raw: string): void {
  $setState(node, state, serializeBlockTypography(raw));
}

export function $getWriterBlockTypography(node: ElementNode): string {
  return $getState(node, state);
}
