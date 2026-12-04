import { fromMatrix, toMatrix, type Table } from './core.js';
export function parseDelimited(s: string, delimiter = ','): string[][] { if (s === '')
    return [['']]; const rows: string[][] = []; let row: string[] = [], field = '', quoted = false, closed = false; for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
        if (c === '"') {
            if (s[i + 1] === '"') {
                field += '"';
                i++;
            }
            else {
                quoted = false;
                closed = true;
            }
        }
        else
            field += c;
        continue;
    }
    if (c === '"' && !field && !closed) {
        quoted = true;
        continue;
    }
    if (c === delimiter) {
        row.push(field);
        field = '';
        closed = false;
        continue;
    }
    if (c === '\n' || c === '\r') {
        if (c === '\r' && s[i + 1] === '\n')
            i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
        closed = false;
        continue;
    }
    if (closed)
        throw Error('Unexpected character after a quoted field');
    field += c;
} if (quoted)
    throw Error('Unclosed quoted field'); if (row.length || field || closed || !/[\r\n]$/.test(s)) {
    row.push(field);
    rows.push(row);
} return rows; }
export function fromDelimited(s: string, delimiter = ','): Table { return fromMatrix(parseDelimited(s.replace(/^\uFEFF/, ''), delimiter)); }
/** Safe spreadsheet-oriented CSV default: prefix potential formulas. JSON retains exact values. */
// eslint-disable-next-line no-control-regex -- Spreadsheet injection defenses must include leading ASCII control characters.
export function toDelimited(t: Table, delimiter = ',', safe = true): string { return toMatrix(t).map(row => row.map(raw => { let v = raw; if (safe && /^[\s\u0000-\u001f]*[=+\-@]/.test(v) && !/^-?\d+(?:\.\d+)?$/.test(v))
    v = "'" + v; return '"' + v.replaceAll('"', '""') + '"'; }).join(delimiter)).join('\r\n'); }
