import { formatTableCsv } from '@/core/writer-v2/table-pro/tableCsv';

export function formatVerifiedTableCsv(
  rows: readonly (readonly { id: string }[])[],
  confirmed: ReadonlyMap<string, string>,
): string {
  return formatTableCsv(rows.map(row => row.map(({ id }) => confirmed.get(id))));
}
