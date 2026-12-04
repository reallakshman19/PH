import type { WriterTableData } from '../types';
import { importHtmlTable } from '../../../../packages/table-pro/src/html-format.js';
import { toWriterV2 } from '../../../../packages/table-pro/src/writer-adapter.js';

export function clipboardHtmlContainsTable(html: string): boolean {
  if (!html.trim()) return false;

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  return !!doc.querySelector('table');
}

export function extractFirstTableFromClipboardHtml(html: string): WriterTableData | null {
  if (!html.trim() || !clipboardHtmlContainsTable(html)) return null;
  // The independent HTML importer owns rowspan/colspan topology, rich runs
  // and inert parsing. No external markup is mounted into the Writer overlay.
  return toWriterV2(importHtmlTable(html)).data;
}
