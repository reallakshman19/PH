import { isNativeTextRow, nativeTextRowId } from './nativeTextRows';
import { isNativeTextSourceIdentity, nativeTextSpanId } from './nativeTextSourceCatalog';
import { isNextLineTextShow } from './provenanceTypes';
import { isAffineNativeTextSpan, isRotatedNativePrefixIntent } from './rotatedTextGeometry';
import {
  createExistingTextSpanId,
} from './model';
import type { ExistingTextFragmentRange } from './types';

type UnknownRecord =
  Record<string, unknown>;

export function validateReconstructExistingTextCommandPayload(
  value: unknown,
  documentKey: string,
): string[] {
  if (isRecord(value) && isRecord(value.intent) && (value.intent.sourceFragment !== undefined || value.intent.sourceFragments !== undefined || value.intent.regionReflow !== undefined)) {
    return ['A text fragment can only use native replacement.'];
  }
  return validateReplaceExistingTextCommandPayload(
    value,
    documentKey,
    false,
  );
}

export function validateReplaceExistingParagraphCommandPayload(value: unknown): string[] {
  const errors: string[] = [];

  if (!isRecord(value)) {
    return ['payload must be an object.'];
  }

  if (value.schemaVersion !== 1) {
    errors.push('payload.schemaVersion must be 1.');
  }

  const paragraph = value.paragraph;
  const intent = value.intent;

  if (!isRecord(paragraph)) {
    errors.push('payload.paragraph must be an object.');
  } else {
    if (typeof paragraph.paragraphId !== 'string' || !paragraph.paragraphId.trim()) {
      errors.push('payload.paragraph.paragraphId must be a non-empty string.');
    }
    if (!Number.isInteger(paragraph.pageIndex) || (paragraph.pageIndex as number) < 0) {
      errors.push('payload.paragraph.pageIndex must be a non-negative integer.');
    }
    if (!Array.isArray(paragraph.lines) || paragraph.lines.length === 0) {
      errors.push('payload.paragraph.lines must be a non-empty array.');
    }
    if (typeof paragraph.fullText !== 'string') {
      errors.push('payload.paragraph.fullText must be a string.');
    }
    if (!isRecord(paragraph.boundsPt)) {
      errors.push('payload.paragraph.boundsPt must be an object.');
    }
  }

  if (!isRecord(intent)) {
    errors.push('payload.intent must be an object.');
  } else {
    if (typeof intent.replacementText !== 'string') {
      errors.push('payload.intent.replacementText must be a string.');
    }
    if (intent.layoutMode !== undefined && intent.layoutMode !== 'preserve-source-lines') {
      errors.push('payload.intent.layoutMode must be preserve-source-lines when provided.');
    }
  }

  return errors;
}

export function validateReplaceExistingTextCommandPayload(
  value: unknown,
  documentKey: string,
  allowRotatedPrefix = true,
): string[] {
  const errors: string[] = [];

  if (!isRecord(value)) {
    return [
      'payload must be an object.',
    ];
  }

  if (value.schemaVersion !== 1) {
    errors.push(
      'payload.schemaVersion must be 1.',
    );
  }

  const span = value.span;
  const intent = value.intent;
  const provenance =
    value.provenance;

  if (!isRecord(span)) {
    errors.push(
      'payload.span must be an object.',
    );
  }
  if (!isRecord(intent)) {
    errors.push(
      'payload.intent must be an object.',
    );
  }
  if (!isRecord(provenance)) {
    errors.push(
      'payload.provenance must be an object.',
    );
  }

  if (
    !isRecord(span)
    || !isRecord(intent)
    || !isRecord(provenance)
  ) {
    return errors;
  }

  const affine = allowRotatedPrefix && intent.nativeFontEdit === true && isAffineNativeTextSpan(span);
  const rotatedPrefix = !affine && allowRotatedPrefix && provenance.operator === 'Tj' && isRotatedNativePrefixIntent(span, intent);
  const reconstructedSource = rotatedPrefix || affine;

  requireNonEmptyString(
    span.revisionId,
    'payload.span.revisionId',
    errors,
  );
  requireNonEmptyString(
    span.pageId,
    'payload.span.pageId',
    errors,
  );
  requireNonEmptyString(
    span.id,
    'payload.span.id',
    errors,
  );
  requireString(
    span.text,
    'payload.span.text',
    errors,
  );
  requireNonNegativeInteger(
    span.pageIndex,
    'payload.span.pageIndex',
    errors,
  );
  requireNonNegativeInteger(
    span.sourceIndex,
    'payload.span.sourceIndex',
    errors,
  );
  requireFiniteTuple6(
    span.transform,
    'payload.span.transform',
    errors,
  );

  if (!isRecord(span.originPt)) {
    errors.push(
      'payload.span.originPt must be an object.',
    );
  } else {
    requireFiniteNumber(
      span.originPt.x,
      'payload.span.originPt.x',
      errors,
    );
    requireFiniteNumber(
      span.originPt.y,
      'payload.span.originPt.y',
      errors,
    );
  }

  for (const field of [
    'advanceWidthPt',
    'sourceHeightPt',
    'horizontalScalePt',
    'fontSizePt',
    'rotationDegrees',
    'skewCosine',
  ] as const) {
    requireFiniteNumber(
      span[field],
      `payload.span.${field}`,
      errors,
    );
  }

  if (
    !reconstructedSource && span.editability !== 'native-replacement-candidate'
  ) {
    errors.push(
      'payload.span.editability must be native-replacement-candidate.',
    );
  }

  if (!Array.isArray(span.reasons)) {
    errors.push(
      'payload.span.reasons must be an array.',
    );
  } else if (!reconstructedSource && span.reasons.length > 0) {
    errors.push(
      'payload.span.reasons must be empty for a native replacement candidate.',
    );
  }

  if (
    typeof span.fontName
      !== 'string'
    || span.fontName.trim()
      .length === 0
  ) {
    errors.push(
      'payload.span.fontName must be a non-empty string for a native replacement candidate.',
    );
  }
  if (
    span.direction !== undefined
    && typeof span.direction
      !== 'string'
  ) {
    errors.push(
      'payload.span.direction must be a string when provided.',
    );
  }
  if (
    typeof span.hasEol
    !== 'boolean'
  ) {
    errors.push(
      'payload.span.hasEol must be boolean.',
    );
  }

  if (
    Array.isArray(span.transform)
    && span.transform.length === 6
    && span.transform.every(
      (entry) =>
        typeof entry === 'number'
        && Number.isFinite(entry),
    )
    && isRecord(span.originPt)
  ) {
    const [
      a,
      b,
      c,
      d,
      x,
      y,
    ] = span.transform as number[];
    const expectedHorizontalScale =
      Math.hypot(a, b);
    const expectedFontSize =
      Math.hypot(c, d);
    const expectedRotation =
      normalizeSignedDegrees(
        Math.atan2(b, a)
        * 180
        / Math.PI,
      );
    const expectedSkew =
      expectedHorizontalScale > 0
      && expectedFontSize > 0
        ? Math.abs(
            (
              a * c
              + b * d
            )
            / (
              expectedHorizontalScale
              * expectedFontSize
            ),
          )
        : Number.NaN;

    requireDerivedNumber(
      span.originPt.x,
      x,
      'payload.span.originPt.x',
      errors,
    );
    requireDerivedNumber(
      span.originPt.y,
      y,
      'payload.span.originPt.y',
      errors,
    );
    requireDerivedNumber(
      span.horizontalScalePt,
      expectedHorizontalScale,
      'payload.span.horizontalScalePt',
      errors,
    );
    requireDerivedNumber(
      span.fontSizePt,
      expectedFontSize,
      'payload.span.fontSizePt',
      errors,
    );
    requireDerivedNumber(
      span.rotationDegrees,
      expectedRotation,
      'payload.span.rotationDegrees',
      errors,
    );
    requireDerivedNumber(
      span.skewCosine,
      expectedSkew,
      'payload.span.skewCosine',
      errors,
    );
  }

  if (
    typeof span.revisionId
      === 'string'
    && span.revisionId
      !== documentKey
  ) {
    errors.push(
      'payload.span.revisionId must match command.documentKey.',
    );
  }

  if (
    typeof span.revisionId
      === 'string'
    && typeof span.pageId
      === 'string'
    && Number.isInteger(
      span.pageIndex,
    )
    && Number.isInteger(
      span.sourceIndex,
    )
    && (
      span.pageIndex as number
    ) >= 0
    && (
      span.sourceIndex as number
    ) >= 0
    && typeof span.id
      === 'string'
  ) {
    const expectedSpanId =
      createExistingTextSpanId(
        {
          revisionId:
            span.revisionId,
          pageId: span.pageId,
          pageIndex: span.pageIndex as number,
        },
        span.sourceIndex as number,
      );
    const nativeSource = span.nativeSource;
    if (span.nativeRow !== undefined) {
      const row = span.nativeRow;
      if (!isNativeTextRow(row) || !isNativeTextSourceIdentity(nativeSource) ||
          nativeTextSpanId(nativeSource) !== nativeTextSpanId(row[0].source) ||
          row.some(({ source }) => source.revisionId !== span.revisionId || source.pageId !== span.pageId ||
            source.pageIndex !== span.pageIndex) ||
          row[row.length - 1].range.end !== (typeof span.text === 'string' ? span.text.length : -1) ||
          nativeTextRowId(row) !== span.id) {
        errors.push('payload.span native row identity does not match its physical members.');
      }
    } else if (nativeSource !== undefined) {
      if (!isNativeTextSourceIdentity(nativeSource) ||
          nativeSource.revisionId !== span.revisionId || nativeSource.pageId !== span.pageId ||
          nativeSource.pageIndex !== span.pageIndex || nativeTextSpanId(nativeSource) !== span.id) {
        errors.push('payload.span native source identity does not match its revision, page and physical operator.');
      }
    } else if (span.id !== expectedSpanId) {
      errors.push(
        'payload.span.id does not match revision/PageId/sourceIndex identity.',
      );
    }
  }

  if (intent.schemaVersion !== 1) {
    errors.push(
      'payload.intent.schemaVersion must be 1.',
    );
  }
  requireNonEmptyString(
    intent.sourceRevisionId,
    'payload.intent.sourceRevisionId',
    errors,
  );
  requireNonEmptyString(
    intent.pageId,
    'payload.intent.pageId',
    errors,
  );
  requireNonEmptyString(
    intent.spanId,
    'payload.intent.spanId',
    errors,
  );
  requireNonNegativeInteger(
    intent.sourceIndex,
    'payload.intent.sourceIndex',
    errors,
  );
  requireString(
    intent.expectedText,
    'payload.intent.expectedText',
    errors,
  );
  requireString(
    intent.replacementText,
    'payload.intent.replacementText',
    errors,
  );

  if (
    intent.sourceEditability !== (reconstructedSource ? 'reconstructed-candidate' : 'native-replacement-candidate')
  ) {
    errors.push(
      'payload.intent.sourceEditability must be native-replacement-candidate.',
    );
  }

  const scopedRowRewrite = provenance.formPath !== undefined && isNativeTextRow(span.nativeRow) &&
    isNativeTextSourceIdentity(span.nativeSource) && !!span.nativeSource.formPath && intent.nativeFontEdit === true;
  if (provenance.formPath !== undefined && (
    intent.nativeFontEdit !== true || (intent.rowRewrite !== undefined && !scopedRowRewrite) || intent.styleOverride !== undefined ||
    !Array.isArray(provenance.formPath) || provenance.formPath.length === 0 || provenance.formPath.length > 8 ||
    provenance.formPath.some(link => !isRecord(link) || typeof link.streamIndex !== 'number' ||
      !Number.isSafeInteger(link.streamIndex) || link.streamIndex < 0 || typeof link.operandStart !== 'number' ||
      !Number.isSafeInteger(link.operandStart) || link.operandStart < 0 ||
      typeof link.formName !== 'string' || link.formName.length === 0 || link.formName.length > 255 ||
      (link.streamRef !== null && typeof link.streamRef !== 'string'))
  )) errors.push('The shared PDF text edit must identify a valid physical Form occurrence.');

  if (intent.regionReflow !== undefined && (!isExistingTextRegionConstraint(intent.regionReflow)
    || intent.styleOverride !== undefined || intent.sourceFragments !== undefined || rotatedPrefix)) {
    errors.push('The selected reflow region must have valid dimensions and no style or fixed-slot overrides.');
  }
  if (intent.nativeFontEdit !== undefined && (intent.nativeFontEdit !== true || intent.regionReflow !== undefined ||
    intent.sourceFragment !== undefined || intent.sourceFragments !== undefined || rotatedPrefix ||
    (provenance.operator !== 'Tj' && provenance.operator !== 'TJ' && !isNextLineTextShow(provenance.operator)))) {
    errors.push('A checked font edit must identify one native text show.');
  }

  if (
    typeof intent.replacementText
      === 'string'
    && !(intent.nativeFontEdit === true || intent.rowRewrite !== undefined
      ? !/\p{Cc}/u.test(intent.replacementText)
      : (intent.regionReflow === undefined ? /^[\x20-\x7e]*$/ : /^[\x20-\x7e\n]*$/).test(intent.replacementText))
  ) {
    errors.push(
      intent.nativeFontEdit === true || intent.rowRewrite !== undefined
        ? 'payload.intent.replacementText cannot contain control characters.'
        : 'payload.intent.replacementText must contain printable ASCII U+0020..U+007E only.',
    );
  }

  if (
    intent.sourceRevisionId
    !== documentKey
  ) {
    errors.push(
      'payload.intent.sourceRevisionId must match command.documentKey.',
    );
  }
  if (
    intent.sourceRevisionId
    !== span.revisionId
  ) {
    errors.push(
      'payload.intent.sourceRevisionId must match payload.span.revisionId.',
    );
  }
  if (
    intent.pageId
    !== span.pageId
  ) {
    errors.push(
      'payload.intent.pageId must match payload.span.pageId.',
    );
  }
  if (
    intent.spanId
    !== span.id
  ) {
    errors.push(
      'payload.intent.spanId must match payload.span.id.',
    );
  }
  if (
    intent.sourceIndex
    !== span.sourceIndex
  ) {
    errors.push(
      'payload.intent.sourceIndex must match payload.span.sourceIndex.',
    );
  }
  if (
    intent.expectedText
    !== span.text
  ) {
    errors.push(
      'payload.intent.expectedText must match payload.span.text.',
    );
  }

  requireNonNegativeInteger(
    provenance.streamIndex,
    'payload.provenance.streamIndex',
    errors,
  );
  if (
    provenance.streamRef
      !== null
    && (
      typeof provenance.streamRef
        !== 'string'
      || provenance.streamRef
        .trim().length === 0
    )
  ) {
    errors.push(
      'payload.provenance.streamRef must be null or a non-empty string.',
    );
  }
  requirePositiveInteger(
    provenance.operatorIndex,
    'payload.provenance.operatorIndex',
    errors,
  );
  if (
    provenance.operator !== 'Tj'
    && provenance.operator !== 'TJ'
    && !isNextLineTextShow(provenance.operator)
  ) {
    errors.push(
      'payload.provenance.operator must be a PDF text show.',
    );
  }

  validateRange(
    provenance.operatorRange,
    'payload.provenance.operatorRange',
    errors,
  );
  validateRange(
    provenance.operandRange,
    'payload.provenance.operandRange',
    errors,
  );

  if (provenance.operator === 'TJ') {
    validateRange(
      provenance.arrayRange,
      'payload.provenance.arrayRange',
      errors,
    );

    if (
      isRecord(
        provenance.arrayRange,
      )
      && isRecord(
        provenance.operandRange,
      )
      && Number.isInteger(
        provenance.arrayRange.start,
      )
      && Number.isInteger(
        provenance.operandRange.start,
      )
      && Number.isInteger(
        provenance.operandRange.end,
      )
      && Number.isInteger(
        provenance.arrayRange.end,
      )
    ) {
      if (
        (provenance.arrayRange.start as number)
        > (provenance.operandRange.start as number)
        || (provenance.operandRange.end as number)
        > (provenance.arrayRange.end as number)
      ) {
        errors.push(
          'payload.provenance operand must be enclosed within the TJ arrayRange.',
        );
      }
    }

    if (
      isRecord(
        provenance.arrayRange,
      )
      && isRecord(
        provenance.operatorRange,
      )
      && Number.isInteger(
        provenance.arrayRange.end,
      )
      && Number.isInteger(
        provenance.operatorRange.start,
      )
      && (provenance.arrayRange.end as number)
      > (provenance.operatorRange.start as number)
    ) {
      errors.push(
        'payload.provenance array must end before the TJ operator begins.',
      );
    }
  } else if (
    isRecord(
      provenance.operatorRange,
    )
    && isRecord(
      provenance.operandRange,
    )
    && Number.isInteger(
      provenance.operandRange.end,
    )
    && Number.isInteger(
      provenance.operatorRange.start,
    )
    && (provenance.operandRange.end as number) >
      (provenance.operatorRange.start as number)
  ) {
    errors.push(
      'payload.provenance operand must end before the Tj operator begins.',
    );
  }

  requireString(
    provenance.decodedText,
    'payload.provenance.decodedText',
    errors,
  );
  if (
    provenance.encoding
      !== 'ascii-literal'
    && provenance.encoding
      !== 'ascii-hex'
  ) {
    errors.push(
      'payload.provenance.encoding must be ascii-literal or ascii-hex.',
    );
  }
  requireNonEmptyString(
    provenance.fontResourceName,
    'payload.provenance.fontResourceName',
    errors,
  );
  requirePositiveFiniteNumber(
    provenance.fontSizePt,
    'payload.provenance.fontSizePt',
    errors,
  );
  requireFiniteTuple6(
    provenance.textMatrix,
    'payload.provenance.textMatrix',
    errors,
  );

  if (intent.rowRewrite !== undefined && (!isExistingTextFragmentRange(intent.rowRewrite, intent.expectedText) ||
      intent.sourceFragment !== undefined || intent.sourceFragments !== undefined || intent.regionReflow !== undefined || (intent.nativeFontEdit !== undefined && !scopedRowRewrite))) {
    errors.push('The row rewrite must identify its original first text show.');
  }
  const ranges = intent.sourceFragments;
  if (ranges !== undefined && (intent.sourceFragment !== undefined || intent.styleOverride !== undefined
    || !isAtomicExistingTextFragmentRanges(ranges, intent.expectedText, intent.replacementText))) {
    errors.push('payload.intent.sourceFragments must contain two to eight ordered changed slots within the original text.');
  }
  const range = intent.rowRewrite ?? (Array.isArray(ranges) ? ranges[0] : intent.sourceFragment);
  if (range !== undefined && (!isExistingTextFragmentRange(range, intent.expectedText) || (intent.styleOverride !== undefined && intent.rowRewrite === undefined))) {
    errors.push('payload.intent.sourceFragment must select part of the original text for a native edit.');
  } else if (provenance.decodedText !== (isExistingTextFragmentRange(range, intent.expectedText)
    ? (intent.expectedText as string).slice(range.start, range.end)
    : intent.expectedText)) {
    errors.push(
      'payload.provenance.decodedText must match payload.intent.expectedText.',
    );
  }

  return errors;
}

export function isExistingTextRegionConstraint(value: unknown): value is import('./types').ExistingTextRegionConstraint {
  if (!isRecord(value)) return false;
  const valid = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 12 && n <= 1200;
  return valid(value.widthPt) && valid(value.heightPt) && (value.followingRows === undefined
    || (Array.isArray(value.followingRows) && value.followingRows.length <= 7 && value.followingRows.every(isRecord)));
}

export function isExistingTextFragmentRange(value: unknown, text: unknown): value is ExistingTextFragmentRange {
  if (typeof text !== 'string' || !isRecord(value)) return false;
  const { start, end } = value;
  return typeof start === 'number' && typeof end === 'number' &&
    Number.isInteger(start) && Number.isInteger(end) &&
    0 <= start && start < end && end <= text.length && end - start < text.length;
}

export function isAtomicExistingTextFragmentRanges(
  value: unknown, text: unknown, replacement: unknown,
): value is readonly ExistingTextFragmentRange[] {
  if (typeof text !== 'string' || typeof replacement !== 'string' || text.length !== replacement.length
    || !Array.isArray(value) || value.length < 2 || value.length > 8) return false;
  let previousEnd = 0;
  for (const range of value) {
    if (!isExistingTextFragmentRange(range, text) || range.start < previousEnd
      || text.slice(previousEnd, range.start) !== replacement.slice(previousEnd, range.start)
      || text.slice(range.start, range.end) === replacement.slice(range.start, range.end)) return false;
    previousEnd = range.end;
  }
  return text.slice(previousEnd) === replacement.slice(previousEnd);
}

function isRecord(
  value: unknown,
): value is UnknownRecord {
  return (
    typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
  );
}

function requireString(
  value: unknown,
  field: string,
  errors: string[],
): void {
  if (typeof value !== 'string') {
    errors.push(
      `${field} must be a string.`,
    );
  }
}

function requireNonEmptyString(
  value: unknown,
  field: string,
  errors: string[],
): void {
  if (
    typeof value !== 'string'
    || value.trim().length === 0
  ) {
    errors.push(
      `${field} must be a non-empty string.`,
    );
  }
}

function requireFiniteNumber(
  value: unknown,
  field: string,
  errors: string[],
): void {
  if (
    typeof value !== 'number'
    || !Number.isFinite(value)
  ) {
    errors.push(
      `${field} must be finite.`,
    );
  }
}

function requirePositiveFiniteNumber(
  value: unknown,
  field: string,
  errors: string[],
): void {
  requireFiniteNumber(
    value,
    field,
    errors,
  );
  if (
    typeof value === 'number'
    && Number.isFinite(value)
    && value <= 0
  ) {
    errors.push(
      `${field} must be positive.`,
    );
  }
}

function requireNonNegativeInteger(
  value: unknown,
  field: string,
  errors: string[],
): void {
  if (
    typeof value !== 'number'
    || !Number.isInteger(value)
    || value < 0
  ) {
    errors.push(
      `${field} must be a non-negative integer.`,
    );
  }
}

function requirePositiveInteger(
  value: unknown,
  field: string,
  errors: string[],
): void {
  if (
    typeof value !== 'number'
    || !Number.isInteger(value)
    || value < 1
  ) {
    errors.push(
      `${field} must be an integer >= 1.`,
    );
  }
}

function requireFiniteTuple6(
  value: unknown,
  field: string,
  errors: string[],
): void {
  if (
    !Array.isArray(value)
    || value.length !== 6
    || value.some(
      (entry) =>
        typeof entry !== 'number'
        || !Number.isFinite(entry),
    )
  ) {
    errors.push(
      `${field} must contain exactly six finite numbers.`,
    );
  }
}

function requireDerivedNumber(
  actual: unknown,
  expected: number,
  field: string,
  errors: string[],
): void {
  if (
    typeof actual !== 'number'
    || !Number.isFinite(actual)
    || !Number.isFinite(expected)
    || Math.abs(
      actual - expected,
    ) > 1e-9
  ) {
    errors.push(
      `${field} must match the value derived from payload.span.transform.`,
    );
  }
}

function normalizeSignedDegrees(
  value: number,
): number {
  if (!Number.isFinite(value)) {
    return value;
  }
  const normalized =
    ((value + 180) % 360 + 360)
    % 360
    - 180;
  return normalized === -180
    ? 180
    : normalized;
}

function validateRange(
  value: unknown,
  field: string,
  errors: string[],
): void {
  if (!isRecord(value)) {
    errors.push(
      `${field} must be an object.`,
    );
    return;
  }
  if (
    typeof value.start !== 'number'
    || !Number.isInteger(value.start)
    || value.start < 0
    || typeof value.end !== 'number'
    || !Number.isInteger(value.end)
    || value.end <= value.start
  ) {
    errors.push(
      `${field} must contain integer start/end with 0 <= start < end.`,
    );
  }
}

export function validateBatchReplaceExistingTextCommandPayload(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return ['payload must be an object.'];
  }
  if (value.schemaVersion !== 1) {
    errors.push('payload.schemaVersion must be 1.');
  }
  if (!Array.isArray(value.items) || value.items.length === 0) {
    errors.push('payload.items must be a non-empty array.');
    return errors;
  }
  for (let i = 0; i < value.items.length; i++) {
    const item = value.items[i];
    if (!isRecord(item)) {
      errors.push(`payload.items[${i}] must be an object.`);
      continue;
    }
    if (typeof item.pageIndex !== 'number' || item.pageIndex < 0 || !Number.isInteger(item.pageIndex)) {
      errors.push(`payload.items[${i}].pageIndex must be a non-negative integer.`);
    }
    if (typeof item.pageId !== 'string' || item.pageId.trim().length === 0) {
      errors.push(`payload.items[${i}].pageId must be a non-empty string.`);
    }
    if (!isRecord(item.span)) {
      errors.push(`payload.items[${i}].span must be an object.`);
    }
    if (typeof item.replacementText !== 'string') {
      errors.push(`payload.items[${i}].replacementText must be a string.`);
    }
  }
  return errors;
}

export function validateEditTableCellTextCommandPayload(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return ['payload must be an object.'];
  }
  if (value.schemaVersion !== 1) {
    errors.push('payload.schemaVersion must be 1.');
  }
  if (typeof value.pageId !== 'string' || value.pageId.trim().length === 0) {
    errors.push('payload.pageId must be a non-empty string.');
  }
  if (typeof value.replacementText !== 'string') {
    errors.push('payload.replacementText must be a string.');
  }
  if (!isRecord(value.cell)) {
    errors.push('payload.cell must be an object.');
  } else {
    if (typeof value.cell.tableId !== 'string' || value.cell.tableId.trim().length === 0) {
      errors.push('payload.cell.tableId must be a non-empty string.');
    }
    if (typeof value.cell.rowIndex !== 'number' || value.cell.rowIndex < 0) {
      errors.push('payload.cell.rowIndex must be a non-negative number.');
    }
    if (typeof value.cell.columnIndex !== 'number' || value.cell.columnIndex < 0) {
      errors.push('payload.cell.columnIndex must be a non-negative number.');
    }
    if (!isRecord(value.cell.bounds)) {
      errors.push('payload.cell.bounds must be an object.');
    } else {
      if (typeof value.cell.bounds.width !== 'number' || value.cell.bounds.width <= 0) {
        errors.push('payload.cell.bounds.width must be a positive number.');
      }
      if (typeof value.cell.bounds.height !== 'number' || value.cell.bounds.height <= 0) {
        errors.push('payload.cell.bounds.height must be a positive number.');
      }
    }
  }
  if (!isRecord(value.span)) {
    errors.push('payload.span must be an object.');
  }
  return errors;
}

export function validateDeleteExistingTextCommandPayload(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return ['payload must be an object.'];
  }
  if (value.schemaVersion !== 1) {
    errors.push('payload.schemaVersion must be 1.');
  }
  if (!isRecord(value.span)) {
    errors.push('payload.span must be an object.');
  }
  if (!isRecord(value.intent)) {
    errors.push('payload.intent must be an object.');
  } else {
    if (value.intent.schemaVersion !== 1) {
      errors.push('payload.intent.schemaVersion must be 1.');
    }
    if (typeof value.intent.spanId !== 'string' || value.intent.spanId.trim().length === 0) {
      errors.push('payload.intent.spanId must be a non-empty string.');
    }
  }
  return errors;
}

export function validateReplaceMultiColumnParagraphCommandPayload(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return ['payload must be an object.'];
  }
  if (value.schemaVersion !== 1) {
    errors.push('payload.schemaVersion must be 1.');
  }
  if (!Number.isInteger(value.pageIndex) || (value.pageIndex as number) < 0) {
    errors.push('payload.pageIndex must be a non-negative integer.');
  }
  if (typeof value.pageId !== 'string' || !value.pageId.trim()) {
    errors.push('payload.pageId must be a non-empty string.');
  }
  if (!isRecord(value.intent)) {
    errors.push('payload.intent must be an object.');
  } else {
    if (value.intent.schemaVersion !== 1) {
      errors.push('payload.intent.schemaVersion must be 1.');
    }
    if (typeof value.intent.replacementText !== 'string') {
      errors.push('payload.intent.replacementText must be a string.');
    }
  }
  return errors;
}

export function validateConvertOcrToNativeTextCommandPayload(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return ['payload must be an object.'];
  }
  if (value.schemaVersion !== 1) {
    errors.push('payload.schemaVersion must be 1.');
  }
  if (!Number.isInteger(value.pageIndex) || (value.pageIndex as number) < 0) {
    errors.push('payload.pageIndex must be a non-negative integer.');
  }
  if (typeof value.pageId !== 'string' || !value.pageId.trim()) {
    errors.push('payload.pageId must be a non-empty string.');
  }
  if (!isRecord(value.intent)) {
    errors.push('payload.intent must be an object.');
  } else {
    if (value.intent.schemaVersion !== 1) {
      errors.push('payload.intent.schemaVersion must be 1.');
    }
    if (typeof value.intent.editedText !== 'string') {
      errors.push('payload.intent.editedText must be a string.');
    }
    if (!isRecord(value.intent.targetBoundsPt)) {
      errors.push('payload.intent.targetBoundsPt must be an object.');
    }
  }
  return errors;
}

export function validateReflowCrossPageTextCommandPayload(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return ['payload must be an object.'];
  }
  if (value.schemaVersion !== 1) {
    errors.push('payload.schemaVersion must be 1.');
  }
  if (!Number.isInteger(value.sourcePageIndex) || (value.sourcePageIndex as number) < 0) {
    errors.push('payload.sourcePageIndex must be a non-negative integer.');
  }
  if (typeof value.sourcePageId !== 'string' || !value.sourcePageId.trim()) {
    errors.push('payload.sourcePageId must be a non-empty string.');
  }
  if (!Number.isInteger(value.targetPageIndex) || (value.targetPageIndex as number) < 0) {
    errors.push('payload.targetPageIndex must be a non-negative integer.');
  }
  if (typeof value.targetPageId !== 'string' || !value.targetPageId.trim()) {
    errors.push('payload.targetPageId must be a non-empty string.');
  }
  if (!isRecord(value.intent)) {
    errors.push('payload.intent must be an object.');
  } else {
    if (value.intent.schemaVersion !== 1) {
      errors.push('payload.intent.schemaVersion must be 1.');
    }
    if (typeof value.intent.text !== 'string') {
      errors.push('payload.intent.text must be a string.');
    }
    if (!isRecord(value.intent.sourceLayout)) {
      errors.push('payload.intent.sourceLayout must be an object.');
    }
    if (!isRecord(value.intent.targetLayout)) {
      errors.push('payload.intent.targetLayout must be an object.');
    }
  }
  return errors;
}

const FRAME_RESIZE_HANDLES: ReadonlySet<string> = new Set([
  'nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w',
]);

function validateFrameRect(value: unknown, field: string, errors: string[]): void {
  if (!isRecord(value)) {
    errors.push(`${field} must be an object.`);
    return;
  }
  requireFiniteNumber(value.x, `${field}.x`, errors);
  requireFiniteNumber(value.y, `${field}.y`, errors);
  requirePositiveFiniteNumber(value.width, `${field}.width`, errors);
  requirePositiveFiniteNumber(value.height, `${field}.height`, errors);
}

/**
 * Shared envelope checks for frame move/resize commands: page identity, the
 * frame geometry the adapter draws from, and intent/payload page agreement.
 */
function validateTextFrameCommandEnvelope(
  value: unknown,
  errors: string[],
): UnknownRecord | null {
  if (!isRecord(value)) {
    errors.push('payload must be an object.');
    return null;
  }
  if (value.schemaVersion !== 1) {
    errors.push('payload.schemaVersion must be 1.');
  }
  requireNonNegativeInteger(value.sourcePageIndex, 'payload.sourcePageIndex', errors);
  requireNonEmptyString(value.sourcePageId, 'payload.sourcePageId', errors);
  const intent = value.intent;
  if (!isRecord(intent)) {
    errors.push('payload.intent must be an object.');
    return null;
  }
  if (intent.schemaVersion !== 1) {
    errors.push('payload.intent.schemaVersion must be 1.');
  }
  requireNonEmptyString(intent.sourceRevisionId, 'payload.intent.sourceRevisionId', errors);
  if (intent.pageIndex !== value.sourcePageIndex) {
    errors.push('payload.intent.pageIndex must equal payload.sourcePageIndex.');
  }
  if (intent.pageId !== value.sourcePageId) {
    errors.push('payload.intent.pageId must equal payload.sourcePageId.');
  }
  const frame = intent.frame;
  if (!isRecord(frame)) {
    errors.push('payload.intent.frame must be an object.');
  } else {
    requireString(frame.text, 'payload.intent.frame.text', errors);
    validateFrameRect(frame.bounds, 'payload.intent.frame.bounds', errors);
    validateFrameRect(frame.originalBounds, 'payload.intent.frame.originalBounds', errors);
    requirePositiveFiniteNumber(frame.fontSizePt, 'payload.intent.frame.fontSizePt', errors);
    requirePositiveFiniteNumber(frame.leadingPt, 'payload.intent.frame.leadingPt', errors);
  }
  if (intent.backgroundColorHex !== undefined
    && (typeof intent.backgroundColorHex !== 'string'
      || !/^#?[0-9a-fA-F]{6}$/.test(intent.backgroundColorHex))) {
    errors.push('payload.intent.backgroundColorHex must be a 6-digit hex colour (#RRGGBB).');
  }
  return intent;
}

export function validateMoveExistingTextBlockCommandPayload(value: unknown): string[] {
  const errors: string[] = [];
  const intent = validateTextFrameCommandEnvelope(value, errors);
  if (!intent) return errors;
  if (intent.sourceSpan !== undefined) {
    const span = intent.sourceSpan;
    const frame = intent.frame;
    if (!isRecord(span)) {
      errors.push('payload.intent.sourceSpan must be an object.');
    } else {
      requireNonNegativeInteger(span.sourceIndex, 'payload.intent.sourceSpan.sourceIndex', errors);
      requireNonEmptyString(span.id, 'payload.intent.sourceSpan.id', errors);
      requireNonEmptyString(span.text, 'payload.intent.sourceSpan.text', errors);
      requireFiniteTuple6(span.transform, 'payload.intent.sourceSpan.transform', errors);
      if (span.revisionId !== intent.sourceRevisionId || span.pageId !== intent.pageId ||
          span.pageIndex !== intent.pageIndex) {
        errors.push('payload.intent.sourceSpan must match the source revision and page.');
      }
      if (!isRecord(frame) || !Array.isArray(frame.spanIds) || frame.spanIds.length !== 1 ||
          frame.spanIds[0] !== span.id || frame.text !== span.text) {
        errors.push('payload.intent.frame must contain only the selected source span.');
      }
    }
  }
  const target = intent.targetPosition;
  if (!isRecord(target)) {
    errors.push('payload.intent.targetPosition must be an object.');
  } else {
    requireFiniteNumber(target.x, 'payload.intent.targetPosition.x', errors);
    requireFiniteNumber(target.y, 'payload.intent.targetPosition.y', errors);
  }
  return errors;
}

export function validateResizeExistingTextBlockCommandPayload(value: unknown): string[] {
  const errors: string[] = [];
  const intent = validateTextFrameCommandEnvelope(value, errors);
  if (!intent) return errors;
  requirePositiveFiniteNumber(intent.newWidthPt, 'payload.intent.newWidthPt', errors);
  if (intent.newHeightPt !== undefined) {
    requirePositiveFiniteNumber(intent.newHeightPt, 'payload.intent.newHeightPt', errors);
  }
  if (typeof intent.handle !== 'string' || !FRAME_RESIZE_HANDLES.has(intent.handle)) {
    errors.push('payload.intent.handle must be one of nw, n, ne, e, se, s, sw, w.');
  }
  if (intent.reflowedText !== undefined) {
    requireString(intent.reflowedText, 'payload.intent.reflowedText', errors);
  }
  if (intent.overflowPolicy !== undefined
    && intent.overflowPolicy !== 'spillover'
    && intent.overflowPolicy !== 'fail-closed') {
    errors.push("payload.intent.overflowPolicy must be 'spillover' or 'fail-closed'.");
  }
  return errors;
}
