const UNRESOLVED = '[unresolved]';

function quoteCsv(value: string): string {
  return '"' + value.replace(/"/g, '""') + '"';
}

function spreadsheetText(value: string): string {
  const signedNumber = /^[+-](?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  // PDF content is untrusted. Keep ordinary signed numbers usable as numbers.
  const formula = /^[\s\uFEFF]*[=+\-@]/u.test(value) || /^[\t\r\n]/u.test(value);
  return formula && !signedNumber.test(value) ? "'" + value : value;
}

export function formatVerifiedTableCsv(
  rows: readonly (readonly { id: string }[])[],
  confirmed: ReadonlyMap<string, string>,
): string {
  return rows.map((row) => row.map(({ id }) => {
    const value = confirmed.get(id);
    return quoteCsv(value === undefined ? UNRESOLVED : spreadsheetText(value));
  }).join(',')).join('\r\n') + '\r\n';
}
