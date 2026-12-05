import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import {
  PS_ISONOTE_ADMISSION_LIMITS,
  PsIsonoteAdmissionError,
  freezePsIsonoteAdmissionEvidence,
  type PsIsonoteAdmissionEvidence,
} from './psIsonoteAdmission';

export class PsIsonoteParseError extends Error {
  readonly code: 'UNTERMINATED_QUOTE';
  readonly row: number;

  constructor(code: 'UNTERMINATED_QUOTE', row: number) {
    super(`PS/ISONOTE table row ${row}: unterminated quoted field.`);
    this.name = 'PsIsonoteParseError';
    this.code = code;
    this.row = row;
  }
}

export interface PsIsonoteMapping {
  /** Legacy field name: holds either a support number or the literal Find text. */
  psNo: string;
  literalFind?: true;
  isonote: string;
  family?: string;
  tagNo?: string;
  confidence?: string;
  pipeLineDesignation?: string;
  pipeLineStem?: string;
  sourceRow: number;
}

export interface PsIsonoteParseOptions {
  pipeLineStemLength?: [number, number];
  /** Checked periodically while parsing large tables. */
  signal?: AbortSignal;
}

export interface PsIsonoteParseResult {
  mappings: PsIsonoteMapping[];
  warnings: string[];
  delimiter: ',' | '\t' | ';' | '|';
  psColumn: string;
  isonoteColumn: string;
  familyColumn?: string;
  tagNoColumn?: string;
  confidenceColumn?: string;
  pipeColumn?: string;
  admission: PsIsonoteAdmissionEvidence;
}

const PS_HEADER_ALIASES = new Set([
  'ps',
  'psno',
  'psnumber',
  'psnum',
  'support',
  'supportid',
  'supportno',
  'supportnumber',
  'supportnum',
  'element',
  'elementname',
  'nameofelement',
  'nameoftheelement',
]);

const FIND_HEADER_ALIASES = new Set(['find', 'findtext', 'search', 'searchtext']);

const ISONOTE_HEADER_ALIASES = new Set([
  'isonote',
  'supportisonote',
  'isonoteinstruction',
  'supportnote',
  'note',
  'instruction',
  'supportinstruction',
  'restraintnote',
  'callout',
  'calloutannotate',
  'callouttext',
  'annotate',
  'annotation',
]);

const FAMILY_HEADER_ALIASES = new Set([
  'family',
  'supportfamily',
  'type',
  'supporttype',
  'category',
  'supportcategory',
  'tag',
  'supporttag',
  'navistag',
  'label',
  'context',
]);

const TAG_NO_HEADER_ALIASES = new Set([
  'tagno',
  'tagnumber',
  'tagnum',
  'tagid',
  'navistagno',
  'navistagnumber',
  'navistagnum',
  'navistagid',
  'id',
  'navisid',
]);

const CONFIDENCE_HEADER_ALIASES = new Set([
  'confidence',
  'conf',
  'c',
  'matchconfidence',
  'certainty',
]);

const PIPE_HEADER_ALIASES = new Set([
  'pipe',
  'pipeline',
  'pipelinedesignation',
  'linenumber',
  'lineno',
  'linenum',
  'line',
  'pipeno',
  'pipenumer',
  'navispipe',
]);

export function extractPipeLineStem(value: string, options: PsIsonoteParseOptions = {}): string | null {
  if (!value) return null;
  const [min, max] = options.pipeLineStemLength || [6, 9];
  const regex = new RegExp(`(?<![0-9])([0-9]{${min},${max}})(?![0-9])`);
  const match = regex.exec(value);
  return match ? match[1] : null;
}

function normalizeHeader(value: string): string {
  return value
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function normalizeDash(value: string): string {
  return value.replace(/[‐‑‒–—−]/g, '-');
}

export function normalizePsNumber(value: string): string | null {
  const normalized = normalizeDash(value)
    .toUpperCase()
    .replace(/\b(?:PS|SUPPORT)\s*(?:NO\.?|NUMBER|NUM|ID)?\s*[-:#]?\s*/g, 'PS-')
    .trim();

  const prefixed = /\bPS\s*-?\s*([A-Z0-9]{2,12}(?:\s*(?:\.|\/)\s*[A-Z0-9]{1,12})*)\b/.exec(normalized);
  if (prefixed) {
    return `PS-${prefixed[1].replace(/\s+/g, '')}`;
  }

  const bare = /^\s*([0-9]{2,12}(?:\s*(?:\.|\/)\s*[A-Z0-9]{1,12})*)\s*$/.exec(normalized);
  if (bare) {
    return `PS-${bare[1].replace(/\s+/g, '')}`;
  }

  return null;
}

function cleanCell(value: string): string {
  return value.replace(/^\uFEFF/, '').trim();
}

function cleanIsonote(value: string): string {
  return cleanCell(value).replace(/\s+/g, ' ');
}

function isClosingQuoteAhead(source: string, index: number, delimiter: string): boolean {
  let cursor = index + 1;
  while (
    cursor < source.length && source[cursor] !== delimiter
    && (source[cursor] === ' ' || source[cursor] === '\t')
  ) {
    cursor += 1;
  }
  if (cursor >= source.length) return true;
  const next = source[cursor];
  return next === delimiter || next === '\n' || next === '\r';
}

function hasClosingQuoteOnPhysicalLine(source: string, startQuoteIndex: number, delimiter: string): boolean {
  for (let cursor = startQuoteIndex + 1; cursor < source.length; cursor += 1) {
    const ch = source[cursor];
    if (ch === '\n' || ch === '\r') {
      break;
    }
    if (ch === '"') {
      if (source[cursor + 1] === '"') {
        cursor += 1;
        continue;
      }
      if (isClosingQuoteAhead(source, cursor, delimiter)) {
        return true;
      }
    }
  }
  return false;
}

function countDelimiterOutsideQuotes(line: string, delimiter: string): number {
  let count = 0;
  let quoted = false;
  let atCellStart = true;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        index += 1;
      } else if (quoted && isClosingQuoteAhead(line, index, delimiter)) {
        quoted = false;
      } else if (quoted && hasClosingQuoteOnPhysicalLine(line, index, delimiter)) {
        // Inch mark (e.g. 6"-PIPE) inside a quoted cell that closes later on this line.
      } else if (quoted) {
        quoted = false;
      } else if (atCellStart) {
        quoted = true;
        atCellStart = false;
      }
    } else if (!quoted && char === delimiter) {
      count += 1;
      atCellStart = true;
    } else if (!quoted && !/\s/.test(char)) {
      atCellStart = false;
    }
  }

  return count;
}

function detectDelimiter(text: string): ',' | '\t' | ';' | '|' {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 12);

  const candidates: Array<',' | '\t' | ';' | '|'> = [',', '\t', ';', '|'];
  const scores = candidates.map((delimiter) => {
    const counts = lines.map((line) => countDelimiterOutsideQuotes(line, delimiter));
    const positive = counts.filter((count) => count > 0);
    return {
      delimiter,
      score: positive.length === 0
        ? 0
        : positive.length * 100 + positive.reduce((sum, count) => sum + count, 0),
    };
  });

  scores.sort((left, right) => right.score - left.score);
  return scores[0]?.score ? scores[0].delimiter : ',';
}

function parseDelimitedText(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let atCellStart = true;
  const source = text.replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];

    if (char === '"') {
      if (quoted && source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (quoted && isClosingQuoteAhead(source, index, delimiter)) {
        quoted = false;
      } else if (
        quoted
        && !cell.includes('\n')
        && !cell.includes('\r')
        && hasClosingQuoteOnPhysicalLine(source, index, delimiter)
      ) {
        // Treat internal inch marks like 6" inside "6"-PIPE" as literal text when the
        // closing delimiter-aligned quote follows later on the same line.
        cell += '"';
      } else if (quoted) {
        quoted = false;
      } else if (atCellStart) {
        cell = '';
        quoted = true;
        atCellStart = false;
      } else {
        cell += '"';
      }
      continue;
    }

    if (!quoted && char === delimiter) {
      row.push(cleanCell(cell));
      cell = '';
      atCellStart = true;
      continue;
    }

    if (!quoted && (char === '\n' || char === '\r')) {
      if (char === '\r' && source[index + 1] === '\n') {
        index += 1;
      }
      row.push(cleanCell(cell));
      rows.push(row);
      row = [];
      cell = '';
      atCellStart = true;
      continue;
    }

    if (!quoted && !/\s/.test(char)) {
      atCellStart = false;
    }
    cell += char;
  }

  if (quoted) {
    throw new PsIsonoteParseError('UNTERMINATED_QUOTE', rows.length + 1);
  }

  row.push(cleanCell(cell));
  rows.push(row);

  return rows
    .map((candidate) => {
      if (delimiter !== '|') return candidate;
      const trimmed = [...candidate];
      if (trimmed[0] === '') trimmed.shift();
      if (trimmed.at(-1) === '') trimmed.pop();
      return trimmed;
    })
    .filter((candidate) => candidate.some((value) => value.length > 0))
    .filter((candidate) => !candidate.every((value) => /^:?-{3,}:?$/.test(value)));
}

function findHeaderIndex(headers: string[], aliases: Set<string>): number {
  return headers.findIndex((header) => aliases.has(normalizeHeader(header)));
}

function inferPsColumn(rows: string[][]): number {
  const width = Math.max(0, ...rows.map((row) => row.length));
  let bestIndex = -1;
  let bestScore = 0;

  for (let column = 0; column < width; column += 1) {
    const values = rows.slice(0, 30).map((row) => row[column] ?? '').filter(Boolean);
    if (values.length === 0) continue;
    const score = values.filter((value) => normalizePsNumber(value) !== null).length / values.length;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = column;
    }
  }

  return bestScore >= 0.5 ? bestIndex : -1;
}

function inferIsonoteColumn(rows: string[][], psColumn: number): number {
  const width = Math.max(0, ...rows.map((row) => row.length));
  let bestIndex = -1;
  let bestScore = -1;

  for (let column = 0; column < width; column += 1) {
    if (column === psColumn) continue;
    const values = rows.slice(0, 30).map((row) => cleanIsonote(row[column] ?? '')).filter(Boolean);
    if (values.length === 0) continue;
    const averageLength = values.reduce((sum, value) => sum + value.length, 0) / values.length;
    const noteSignals = values.filter((value) => /\b(?:REST|GUIDE|STOP|HOLD|SPRING|GAP|KN)\b/i.test(value)).length;
    const score = averageLength + noteSignals * 20;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = column;
    }
  }

  return bestIndex;
}

export function parsePsIsonoteTable(text: string, options: PsIsonoteParseOptions = {}): PsIsonoteParseResult {
  const delimiter = detectDelimiter(text);
  const rows = parseDelimitedText(text, delimiter);

  if (rows.length === 0) {
    throw new Error('The PS/ISONOTE table is empty.');
  }

  if (rows.length > PS_ISONOTE_ADMISSION_LIMITS.maxRows) {
    throw new PsIsonoteAdmissionError('REJECTED_ROW_COUNT', {
      metric: 'rowCount',
      actual: rows.length,
      limit: PS_ISONOTE_ADMISSION_LIMITS.maxRows,
    });
  }

  let measuredColumns = 0;
  let measuredMaxCellCodeUnits = 0;
  for (const row of rows) {
    throwIfAborted(options.signal, 'parse PS/ISONOTE table');
    measuredColumns = Math.max(measuredColumns, row.length);
    if (measuredColumns > PS_ISONOTE_ADMISSION_LIMITS.maxColumns) {
      throw new PsIsonoteAdmissionError('REJECTED_COLUMN_COUNT', {
        metric: 'columnCount',
        actual: measuredColumns,
        limit: PS_ISONOTE_ADMISSION_LIMITS.maxColumns,
      });
    }
    for (const cell of row) {
      measuredMaxCellCodeUnits = Math.max(measuredMaxCellCodeUnits, cell.length);
      if (measuredMaxCellCodeUnits > PS_ISONOTE_ADMISSION_LIMITS.maxCellCodeUnits) {
        throw new PsIsonoteAdmissionError('REJECTED_CELL_SIZE', {
          metric: 'cellCodeUnits',
          actual: measuredMaxCellCodeUnits,
          limit: PS_ISONOTE_ADMISSION_LIMITS.maxCellCodeUnits,
        });
      }
    }
  }

  const firstRow = rows[0];
  const normalizedFirst = firstRow.map(normalizeHeader);
  const canHaveHeader = rows.length > 1;
  const hasThreeColFindHeader = canHaveHeader
    && firstRow.length === 3
    && FIND_HEADER_ALIASES.has(normalizedFirst[0])
    && ISONOTE_HEADER_ALIASES.has(normalizedFirst[2] ?? '');
  const hasTwoColFindHeader = canHaveHeader
    && firstRow.length === 2
    && FIND_HEADER_ALIASES.has(normalizedFirst[0])
    && ISONOTE_HEADER_ALIASES.has(normalizedFirst[1] ?? '');
  const hasFindHeader = hasThreeColFindHeader || hasTwoColFindHeader;
  const hasLegacyHeader = canHaveHeader
    && normalizedFirst.some((header) => PS_HEADER_ALIASES.has(header))
    && normalizedFirst.some((header) => ISONOTE_HEADER_ALIASES.has(header));
  const hasHeader = hasLegacyHeader || hasFindHeader;
  if (
    canHaveHeader
    && firstRow.length === 3
    && FIND_HEADER_ALIASES.has(normalizedFirst[0])
    && FAMILY_HEADER_ALIASES.has(normalizedFirst[1] ?? '')
    && !hasHeader
  ) {
    throw new Error('Use Find, Label, Callout as the three column headings.');
  }
  const positional = !hasLegacyHeader && (firstRow.length === 3 || hasTwoColFindHeader);

  const headers = hasHeader
    ? firstRow
    : firstRow.map((_, index) => `Column ${index + 1}`);
  const dataRows = hasHeader ? rows.slice(1) : rows;

  let psColumn = findHeaderIndex(headers, PS_HEADER_ALIASES);
  let isonoteColumn = findHeaderIndex(headers, ISONOTE_HEADER_ALIASES);
  let familyColumn = positional ? (hasTwoColFindHeader ? -1 : 1) : findHeaderIndex(headers, FAMILY_HEADER_ALIASES);
  const tagNoColumn = findHeaderIndex(headers, TAG_NO_HEADER_ALIASES);
  const confidenceColumn = findHeaderIndex(headers, CONFIDENCE_HEADER_ALIASES);
  const pipeColumn = findHeaderIndex(headers, PIPE_HEADER_ALIASES);

  if (positional) {
    psColumn = 0;
    isonoteColumn = hasTwoColFindHeader ? 1 : 2;
  } else {
    if (psColumn < 0) psColumn = inferPsColumn(dataRows);
    if (isonoteColumn < 0) isonoteColumn = inferIsonoteColumn(dataRows, psColumn);
    if (hasTwoColFindHeader) familyColumn = -1;
  }

  if (psColumn < 0) {
    throw new Error('Could not identify the PS No. column. Use a header such as "PS No." or "Support Number".');
  }
  if (isonoteColumn < 0) {
    throw new Error('Could not identify the ISONOTE column. Use a header such as "ISONOTE" or "Support ISONOTE".');
  }

  const warnings: string[] = [];
  const byPsNumber = new Map<string, PsIsonoteMapping>();

  function pushWarning(warning: string): void {
    warnings.push(warning);
    if (warnings.length > PS_ISONOTE_ADMISSION_LIMITS.maxDiagnosticCount) {
      throw new PsIsonoteAdmissionError('REJECTED_DIAGNOSTIC_COUNT', {
        metric: 'diagnosticCount',
        actual: warnings.length,
        limit: PS_ISONOTE_ADMISSION_LIMITS.maxDiagnosticCount,
      });
    }
  }

  dataRows.forEach((row, dataIndex) => {
    throwIfAborted(options.signal, 'parse PS/ISONOTE table');
    const sourceRow = dataIndex + (hasHeader ? 2 : 1);
    const rawRow = row;
    const expectedPositionalCols = hasTwoColFindHeader ? 2 : 3;
    const twoColWithBlankMiddle = hasTwoColFindHeader && rawRow.length === 3 && !cleanCell(rawRow[1] ?? '');
    if (positional && rawRow.length !== expectedPositionalCols && !twoColWithBlankMiddle) {
      pushWarning(
        hasTwoColFindHeader
          ? `Row ${sourceRow}: expected Find and Callout columns; quote commas within text.`
          : `Row ${sourceRow}: expected Find, optional Label, and Callout. Keep the middle cell blank if unused; quote commas within text.`,
      );
      return;
    }
    const effectiveIsonoteCol = twoColWithBlankMiddle ? 2 : isonoteColumn;
    const rawPs = rawRow[psColumn] ?? '';
    const legacyPs = normalizePsNumber(rawPs);
    const isLegacyPsToken = /^PS\s*[-‐‑‒–—−]\s*[0-9]{2,12}(?:\s*[./]\s*[A-Z0-9]{1,12})*$/i.test(rawPs);
    // Keep positional PS rows backward-compatible when their first field is a numeric PS
    // identifier; non-PS tokens (including "PS-AB") or rows in a <=3-column table without a
    // valid PS identifier fall back cleanly to literal Find matching.
    const literalFind = (positional && (hasFindHeader || !isLegacyPsToken))
      || (!positional && firstRow.length <= 3 && !legacyPs && rawPs.trim().length > 0);
    const psNo = literalFind ? normalizeDash(rawPs).replace(/\s+/g, ' ').toUpperCase() : legacyPs;
    const isonote = cleanIsonote(rawRow[effectiveIsonoteCol] ?? '');
    const family = familyColumn >= 0 ? cleanCell(row[familyColumn] ?? '') : '';
    const tagNo = tagNoColumn >= 0 ? cleanCell(row[tagNoColumn] ?? '') : '';
    const confidence = confidenceColumn >= 0 ? cleanCell(row[confidenceColumn] ?? '') : '';
    const pipeLineDesignation = pipeColumn >= 0 ? cleanCell(row[pipeColumn] ?? '') : '';
    const pipeLineStem = pipeLineDesignation ? (extractPipeLineStem(pipeLineDesignation, options) || undefined) : undefined;

    if (!rawPs.trim() && !isonote) return;
    if (!psNo) {
      pushWarning(`Row ${sourceRow}: ignored empty or invalid Find text "${rawPs}".`);
      return;
    }
    if (!isonote) {
      pushWarning(`Row ${sourceRow}: ignored ${psNo} because ISONOTE is empty.`);
      return;
    }

    const existing = byPsNumber.get(psNo);
    if (existing) {
      if (existing.isonote !== isonote || (existing.family ?? '') !== family) {
        pushWarning(
          `Row ${sourceRow}: conflicting ISONOTE for ${psNo}; kept row ${existing.sourceRow}.`,
        );
      }
      return;
    }

    byPsNumber.set(psNo, {
      psNo,
      literalFind: literalFind ? true : undefined,
      isonote,
      family: family || undefined,
      tagNo: tagNo || undefined,
      confidence: confidence || undefined,
      pipeLineDesignation: pipeLineDesignation || undefined,
      pipeLineStem,
      sourceRow,
    });
  });

  const mappings = Array.from(byPsNumber.values());
  if (mappings.length === 0) {
    throw new Error('No valid Find and Callout rows were found.');
  }

  if (mappings.length > PS_ISONOTE_ADMISSION_LIMITS.maxMappingCount) {
    throw new PsIsonoteAdmissionError('REJECTED_MAPPING_COUNT', {
      metric: 'mappingCount',
      actual: mappings.length,
      limit: PS_ISONOTE_ADMISSION_LIMITS.maxMappingCount,
    });
  }

  const admission = freezePsIsonoteAdmissionEvidence({
    evidenceProfileId: 'PS_ISONOTE_ADMISSION_EVIDENCE_V1',
    limits: PS_ISONOTE_ADMISSION_LIMITS,
    measuredRows: rows.length,
    measuredColumns,
    measuredMaxCellCodeUnits,
    measuredMappingCount: mappings.length,
    measuredDiagnosticCount: warnings.length,
    admissionOutcome: 'ADMITTED',
  });

  return {
    mappings,
    warnings,
    delimiter,
    psColumn: headers[psColumn] ?? `Column ${psColumn + 1}`,
    isonoteColumn: headers[isonoteColumn] ?? `Column ${isonoteColumn + 1}`,
    familyColumn: familyColumn >= 0 ? headers[familyColumn] : undefined,
    tagNoColumn: tagNoColumn >= 0 ? headers[tagNoColumn] : undefined,
    confidenceColumn: confidenceColumn >= 0 ? headers[confidenceColumn] : undefined,
    pipeColumn: pipeColumn >= 0 ? headers[pipeColumn] : undefined,
    admission,
  };
}
