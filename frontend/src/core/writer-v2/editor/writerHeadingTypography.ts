/** Default sizes for semantic Writer headings; explicit inline sizes still win. */
export const WRITER_HEADING_SIZE = { h1: 18, h2: 14, h3: 12, h4: 13, h5: 12.35, h6: 11.375 } as const;

// Shared Writer preview and PDF text-flow defaults. Imported explicit spacing wins.
export const WRITER_PARAGRAPH_SPACING = { line: 1.35, after: 4 } as const;
export const WRITER_HEADING_SPACING = {
  h1: { line: 1.2, after: 6 }, h2: { line: 1.25, after: 5 }, h3: { line: 1.3, after: 4 },
  h4: { line: 1.35, after: 4 }, h5: { line: 1.35, after: 3 }, h6: { line: 1.35, after: 3 },
} as const;
