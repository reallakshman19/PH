import { FREE_TEXT_FONTS, MAX_FREE_TEXT_FONT_SIZE, MIN_FREE_TEXT_FONT_SIZE, type FreeTextFace } from './freeTextTypography';

export interface CalloutTextRun {
  text: string;
  face?: FreeTextFace;
  fontSize?: number;
}

export const normalizeFreeTextNewlines = (text: string): string => text.replace(/\r\n?/g, '\n');

export function isCalloutRunSize(value: unknown): value is number {
  return typeof value === 'number' && value >= MIN_FREE_TEXT_FONT_SIZE && value <= MAX_FREE_TEXT_FONT_SIZE;
}

/** Retain typed overrides only when their complete text agrees with /Contents. */
export function normalizeCalloutTextRuns(value: unknown, text: string): CalloutTextRun[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const runs: CalloutTextRun[] = [];
  for (const run of value) {
    if (!run || typeof run.text !== 'string'
      || (run.face !== undefined && (typeof run.face !== 'string' || !Object.hasOwn(FREE_TEXT_FONTS, run.face)))
      || (run.fontSize !== undefined && !isCalloutRunSize(run.fontSize))) return undefined;
    const content = normalizeFreeTextNewlines(run.text);
    if (!content) continue;
    const previous = runs.at(-1);
    if (previous && previous.face === run.face && previous.fontSize === run.fontSize) {
      previous.text += content;
    } else {
      runs.push({
        text: content,
        ...(run.face !== undefined && { face: run.face }),
        ...(run.fontSize !== undefined && { fontSize: run.fontSize }),
      });
    }
  }
  if (!runs.some((run) => run.face !== undefined || run.fontSize !== undefined)
    || runs.map((run) => run.text).join('') !== normalizeFreeTextNewlines(text)) return undefined;
  return runs;
}

/** A plain-text edit in the inspector keeps the formatting of unchanged text. */
export function replaceCalloutPlainText(runs: CalloutTextRun[], nextText: string): CalloutTextRun[] | undefined {
  const before = Array.from(runs.map((run) => run.text).join(''));
  const after = Array.from(normalizeFreeTextNewlines(nextText));
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  let offset = 0;
  let inherited = runs[0];
  const prefix: CalloutTextRun[] = [];
  const suffix: CalloutTextRun[] = [];
  for (const run of runs) {
    const characters = Array.from(run.text);
    if (offset < start) {
      prefix.push({ ...run, text: characters.slice(0, start - offset).join('') });
      inherited = run;
    }
    if (offset + characters.length > oldEnd) {
      suffix.push({ ...run, text: characters.slice(Math.max(0, oldEnd - offset)).join('') });
    }
    offset += characters.length;
  }
  return normalizeCalloutTextRuns([
    ...prefix,
    { ...inherited, text: after.slice(start, newEnd).join('') },
    ...suffix,
  ], nextText);
}
