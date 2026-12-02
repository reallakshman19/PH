// Review candidates only. Never infer absent operators, digits, signs or exponents.
const units: Readonly<Record<string, string>> = Object.freeze({
  h: 'h', s: 's', m: 'm', mm: 'mm', cm: 'cm', km: 'km', g: 'g', kg: 'kg',
  N: 'N', kN: 'kN', Pa: 'Pa', kPa: 'kPa', MPa: 'MPa', bar: 'bar', J: 'J',
  'km/s': 'km/s', 'km/sec': 'km/s', 'kms-1': 'km/s', 'kms^-1': 'km/s',
  'm/s': 'm/s', 'ms-1': 'm/s', 'ms^-1': 'm/s',
  'm/s^2': 'm/s²', 'm/s2': 'm/s²', 'ms^-2': 'm/s²', 'ms-2': 'm/s²',
});

export function canonicalNumericRead(raw: string): string | undefined {
  // Reject line breaks before whitespace normalization: one selected line only.
  const text = raw.trim();
  if (text.length > 80 || /[\r\n]/u.test(text)) return;
  const match = /^([+−-]?[0-9]{1,12}(?:\.[0-9]{1,8})?)[ \t\u00a0]*([a-zA-Z][a-zA-Z0-9\s/⁻−\-¹²^]*)$/u.exec(text);
  if (!match) return;
  const unit = match[2].replace(/\s/gu, '').replace(/⁻¹/gu, '^-1')
    .replace(/⁻²/gu, '^-2').replace(/²/gu, '^2').replace(/−/gu, '-');
  return Object.hasOwn(units, unit) ? `${match[1].replace('−', '-')} ${units[unit]}` : undefined;
}

export interface NumericReview {
  tesseract: string;
  alternative?: string;
  outcome: 'additional' | 'same' | 'unresolved' | 'unavailable';
}

export function compareNumericReads(tesseract: string, fixed: string | null, tight: string | null): NumericReview {
  const baseline = tesseract.trim().slice(0, 160);
  if (fixed === null || tight === null) return { tesseract: baseline, outcome: 'unavailable' };
  const normalized = canonicalNumericRead(fixed);
  if (!normalized || canonicalNumericRead(tight) !== normalized) {
    return { tesseract: baseline, outcome: 'unresolved' };
  }
  if (canonicalNumericRead(baseline) === normalized) return { tesseract: baseline, outcome: 'same' };
  return { tesseract: baseline, alternative: normalized, outcome: 'additional' };
}

export const NUMERIC_ASSET_DIRECTORY = 'ocr-numeric-v1';
export const NUMERIC_MODEL_FILE = 'en-ppocrv5-mobile-rec.onnx';
