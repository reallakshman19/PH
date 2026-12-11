import { describe, expect, it } from 'vitest';
import type { OcrDocumentResult, OcrLine, OcrWord } from '../../types';
import { exportOcrToMarkdown } from '../../export/ocrStructuredDocumentExporter';
import { detectOcrEquationCandidates } from '../ocrEquationCandidates';
import { structureRecognizedOcrPage } from '../ocrRecognizedStructure';

function sample(id: string, text: string, x: number, y: number, width: number, height = 10) {
  const bbox = { x, y, width, height };
  const word: OcrWord = { id: `word-${id}`, pageIndex: 0, text, normalizedText: text, confidence: 0.95, bbox };
  const line: OcrLine = { id: `line-${id}`, pageIndex: 0, text, confidence: 0.95, bbox, wordIds: [word.id] };
  return { word, line };
}

describe('recognized OCR structure', () => {
  it('creates editable draft math and retains complex math as a review candidate', () => {
    const source = [
      sample('formula', 'F = Gm₁m₂ / r²', 20, 220, 92),
      sample('complex', 'E = ∫ 2x dx', 20, 200, 110),
      sample('prose', 'The work done = zero.', 20, 180, 160),
      sample('number', '42. b.', 20, 160, 45),
    ];
    const words = source.map(({ word }) => word);
    const lines = source.map(({ line }) => line);
    const blocks = structureRecognizedOcrPage({ pageIndex: 0, width: 400, height: 350, words, lines, detectTables: false });
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ type: 'equation', latex: 'F =\\frac{Gm_{1}m_{2}}{r^{2}}',
      wordIds: ['word-formula'], latexVerified: false, verificationStatus: 'draft' });
    expect(blocks[1]).toMatchObject({ type: 'equation', latexVerified: false, verificationStatus: 'unverified' });
    expect(blocks[1].latex).toBeUndefined();
    const result: OcrDocumentResult = {
      documentFingerprint: 'formula-fixture', engineId: 'tesseract-js', profileId: 'clean-scan', createdAt: '2026-01-01T00:00:00Z',
      diagnostics: [], pages: [{ pageIndex: 0, pageNumber: 1, status: 'success', words, lines, blocks }],
    };
    const markdown = exportOcrToMarkdown(result);
    expect(markdown).toContain('Equation review needed');
    expect(markdown).not.toContain('$$');
  });

  it('uses an ink rule and one aligned numerator and denominator for a stacked fraction', () => {
    const source = [sample('top', 'Gm₁m₂', 24, 85, 24), sample('rule', '—', 20, 80, 35, 1), sample('bottom', 'r²', 26, 67, 12)];
    const words = source.map(({ word }) => word);
    const lines = source.map(({ line }) => line);
    const input = { pageIndex: 0, lines, words, tableWordIds: new Set<string>() };
    expect(detectOcrEquationCandidates(input)[0]).toMatchObject({
      latex: '\\frac{Gm_{1}m_{2}}{r^{2}}', wordIds: ['word-top', 'word-rule', 'word-bottom'], verificationStatus: 'draft',
    });
    expect(detectOcrEquationCandidates({ ...input, lines: [lines[0], lines[2]] })).toEqual([]);
    expect(detectOcrEquationCandidates({ ...input, tableWordIds: new Set(['word-rule']) })).toEqual([]);
  });

  it('retains signed powers and avoids drafting a fraction with ambiguous scope', () => {
    const witnesses = [
      sample('dimensions', 'M⁻¹ L³ T⁻²', 20, 200, 62),
      sample('relation', 'x≤y', 20, 160, 30),
      sample('ambiguous', 'F = a / b c', 20, 120, 68),
      sample('explicit', 'G = a / (b c)', 20, 80, 76),
    ];
    const blocks = detectOcrEquationCandidates({
      pageIndex: 0,
      lines: witnesses.map(({ line }) => line),
      words: witnesses.map(({ word }) => word),
      tableWordIds: new Set(),
    });
    expect(blocks.map(({ text, latex, latexVerified, verificationStatus }) =>
      [text, latex, latexVerified, verificationStatus])).toEqual([
      ['M⁻¹ L³ T⁻²', 'M^{-1} L^{3} T^{-2}', false, 'draft'],
      ['x≤y', 'x\\leq y', false, 'draft'],
      ['F = a / b c', undefined, false, 'unverified'],
      ['G = a / (b c)', 'G =\\frac{a}{(b c)}', false, 'draft'],
    ]);
  });

  it('uses the displayed orientation for signed fractions while retaining source PDF bounds', () => {
    // The source PDF axes are transposed by the page's 90-degree viewport.
    const source = [
      sample('top', '−m₁', 60, 20, 8, 16),
      sample('rule', '—', 70, 16, 1, 26),
      sample('bottom', 'r²', 74, 22, 8, 11),
    ];
    const blocks = detectOcrEquationCandidates({
      pageIndex: 0,
      lines: source.map(({ line }) => line),
      words: source.map(({ word }) => word),
      tableWordIds: new Set(),
      viewportTransform: [0, 1, 1, 0, 0, 0],
    });
    expect(blocks[0]).toMatchObject({
      bbox: { x: 60, y: 16, width: 22, height: 26 },
      latex: '\\frac{-m_{1}}{r^{2}}',
      wordIds: ['word-top', 'word-rule', 'word-bottom'],
      latexVerified: false,
    });
  });

  it('drafts an isolated simple radical and keeps invalid grouping in review', () => {
    const source = [
      sample('root', '√17', 20, 100, 28),
      sample('unbalanced', 'F = a / (b', 20, 80, 38),
      sample('compound', 'F = a-b / c', 20, 60, 42),
    ];
    const blocks = detectOcrEquationCandidates({
      pageIndex: 0,
      lines: source.map(({ line }) => line),
      words: source.map(({ word }) => word),
      tableWordIds: new Set(),
    });
    expect(blocks.map(({ latex }) => latex)).toEqual(['\\sqrt{17}', undefined, undefined]);
    expect(blocks.every(({ latexVerified }) => latexVerified === false)).toBe(true);
  });

  it('keeps surrounding prose when only the table owns the aligned rows', () => {
    const lead = sample('lead', 'Read this paragraph first.', 10, 295, 185);
    const table = [
      sample('h1', 'Name', 10, 160, 23), sample('h2', 'Mass', 95, 160, 22), sample('h3', 'Value', 173, 160, 25),
      sample('a1', 'Alpha', 10, 145, 27), sample('a2', '1.5', 95, 145, 13), sample('a3', '24', 173, 145, 11),
      sample('b1', 'Beta', 10, 130, 22), sample('b2', '0.5', 95, 130, 13), sample('b3', '12', 173, 130, 11),
    ];
    const words = [lead.word, ...table.map(({ word }) => word)];
    const lines = [lead.line, ...table.map(({ line }) => line)];
    const rect = { x: 5, y: 125, width: 215, height: 180 };
    const blocks = structureRecognizedOcrPage({ pageIndex: 0, width: 400, height: 350, words, lines, detectTables: true,
      blocks: [{ id: 'paragraph-table-source', type: 'paragraph', rect, bbox: rect, text: words.map(({ text }) => text).join(' '),
        wordIds: words.map(({ id }) => id), lineIds: lines.map(({ id }) => id) }],
    });
    expect(blocks[0]).toMatchObject({ type: 'paragraph', text: lead.word.text, wordIds: [lead.word.id], lineIds: [lead.line.id] });
    expect(blocks[1]).toMatchObject({ type: 'table', wordIds: table.map(({ word }) => word.id) });
  });

  it('keeps two formula and diagram rows out of automatic table recognition', () => {
    const source = [
      sample('a1', 'F ∝ m₁m₂ / r²', 20, 200, 60), sample('a2', 'm₁', 145, 200, 12), sample('a3', 'm₂', 220, 200, 12),
      sample('b1', 'F = Gm₁m₂ / r²', 20, 180, 60), sample('b2', 'r', 145, 180, 12), sample('b3', 'A', 220, 180, 12),
    ];
    const blocks = structureRecognizedOcrPage({ pageIndex: 0, width: 400, height: 350, minTableRows: 3,
      words: source.map(({ word }) => word), lines: source.map(({ line }) => line), detectTables: true });
    expect(blocks.map(({ type }) => type)).toEqual(['equation', 'equation']);
  });
});

it('retains distinct editable prose before and after a claimed table and discards stale mixed line IDs',()=>{
 const head=sample('before','Before schedule',10,300,90),tail=sample('after','After schedule',10,80,90);
 const table=[sample('h1','TAG',10,160,23),sample('h2','MASS',95,160,22),sample('h3','VALUE',173,160,25),sample('a1','P001',10,145,27),sample('a2','001.5',95,145,20),sample('a3','24',173,145,11),sample('b1','P002',10,130,27),sample('b2','−12.5',95,130,22),sample('b3','12',173,130,11)];
 const source=[head,...table,tail],words=source.map(s=>s.word);
 const stale={...head.line,id:'mixed-line',wordIds:[head.word.id,table[0].word.id]};
 const rect={x:10,y:80,width:200,height:230};
 const result=structureRecognizedOcrPage({pageIndex:0,width:400,height:350,words,lines:[...source.map(s=>s.line),stale],detectTables:true,blocks:[{id:'source',type:'paragraph',rect,wordIds:words.map(w=>w.id),lineIds:[head.line.id,tail.line.id,stale.id],text:words.map(w=>w.text).join(' ')}]});
 const prose=result.filter(b=>b.type==='paragraph');
 expect(prose.map(b=>b.text)).toEqual(['Before schedule','After schedule']);
 expect(prose.map(b=>b.lineIds)).toEqual([[head.line.id],[tail.line.id]]);
 expect(new Set(result.flatMap(b=>b.wordIds??[])).size).toBe(words.length);
 expect(result.find(b=>b.type==='table')?.text).toContain('−12.5');
});
