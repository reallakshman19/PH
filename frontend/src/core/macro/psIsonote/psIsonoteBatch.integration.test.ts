// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { executeMacroRecipe } from '../executor';
import { buildDefaultStep } from '../schema/opSchema';
import { parsePsIsonoteTable } from './psIsonoteTable';
import { buildPsIsonoteAnnotationRecipe, scanPsIsonoteReferences } from './psIsonoteRecipe';
import { verifyPsIsonoteOutput } from './psIsonoteVerification';
import type { MacroRecipe } from '../types';

const scope = { selector: { mode: 'all' as const }, tolerance: 'exact' as const };

async function drawing() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([792, 612]);
  first.drawText('VALVE-12   VALVE-12A   VALVE-12', { x: 120, y: 390, size: 12, font });
  const second = pdf.addPage([792, 612]);
  second.drawText('PS-654321.7', { x: 120, y: 390, size: 12, font });
  second.drawText('ISO Note: Expected note', { x: 120, y: 300, size: 12, font });
  pdf.addPage([792, 612]);
  return pdf.save();
}

describe('ISO Note batch, real PDF round trip', () => {
  it('runs the schema default batch with a visible note and matching marker', async () => {
    const input = await drawing();
    const step = buildDefaultStep('place_isonote_batch');
    if (step.op !== 'place_isonote_batch') throw new Error('Expected an ISO Note batch default.');
    const { callout, mappingHash } = step.placements[0];
    expect(callout.id).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(callout).not.toHaveProperty('occurrenceId');
    expect(callout.primitives.some((item) => item.type === 'text' && item.text.includes(callout.note))).toBe(true);

    const result = await executeMacroRecipe(
      { id: 'schema-default-batch', name: 'Default batch', steps: [step] },
      { workingBytes: input, pageCount: 3, fileName: 'input.pdf', selectedPages: [] },
    );
    expect(result.success, result.logs.join('\n')).toBe(true);
    const verification = await verifyPsIsonoteOutput({
      outputBytes: result.finalBytes,
      outputDocumentKey: null,
      expectedPageCount: 3,
      expectedMarkers: [{
        psNo: callout.psNo, occurrenceId: callout.id, mappingHash, pageNumber: 1,
        professionalModel: callout, visibleNoteText: callout.note,
      }],
      requirePairedNote: true,
    });
    expect(verification.verified).toBe(true);
    expect(verification.verifiedMarkerCount).toBe(1);
  });

  it('uses a single write and finds existing markers without matching generated callout text', async () => {
    const input = await drawing();
    const inputHash = await FileAdapter.hashBytes(input);
    const parsed = parsePsIsonoteTable([
      'valve-12,,"Inspect VALVE-12, including ""bonnet"""',
      'VALVE-12,,"Inspect VALVE-12, including ""bonnet"""',
      'VALVE-12,Review,Conflicting callout',
      'PS-654321.7,REST,"REST(4kN)"',
    ].join('\n'));
    expect(parsed.mappings).toHaveLength(2);
    expect(parsed.warnings).toEqual([expect.stringContaining('conflicting ISONOTE')]);
    expect(parsed.mappings[0]).toMatchObject({ psNo: 'VALVE-12', literalFind: true, isonote: 'Inspect VALVE-12, including "bonnet"' });
    expect(parsed.mappings[0].family).toBeUndefined();
    expect(parsed.mappings[1]).toMatchObject({ psNo: 'PS-654321.7', family: 'REST' });

    const scan = await scanPsIsonoteReferences(input, parsed.mappings, scope);
    expect(scan.references.map(({ psNo, pageNumber }) => [psNo, pageNumber])).toEqual([
      ['VALVE-12', 1], ['VALVE-12', 1], ['PS-654321.7', 2],
    ]);
    const { recipe, callouts } = buildPsIsonoteAnnotationRecipe(scan);
    expect(recipe.steps.map(({ op }) => op)).toEqual(['place_isonote_batch']);
    const load = vi.spyOn(PDFDocument, 'load');
    const save = vi.spyOn(PDFDocument.prototype, 'save');
    const draw = vi.spyOn(PdfEditAdapter, 'drawTextOnPages');
    let result;
    try {
      result = await executeMacroRecipe(recipe, { workingBytes: input, pageCount: 3, fileName: 'input.pdf', selectedPages: [] });
      expect(result.logs).toContain('Placed and verified 3 ISO Note callout(s).');
      expect(result.success).toBe(true);
      expect(draw).not.toHaveBeenCalled();
      expect(load).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
    expect(await FileAdapter.hashBytes(input)).toBe(inputHash);
    expect(await FileAdapter.hashBytes(result!.finalBytes)).not.toBe(inputHash);
    const verification = await verifyPsIsonoteOutput({
      outputBytes: result!.finalBytes,
      outputDocumentKey: null,
      expectedPageCount: 3,
      expectedMarkers: callouts.map((callout) => ({ ...callout, visibleNoteText: callout.professionalModel!.note })),
    });
    expect(verification.verified).toBe(true);
    expect(verification.actualPageCount).toBe(3);
    expect(verification.verifiedMarkerCount).toBe(3);
    const reopened = await scanPsIsonoteReferences(result!.finalBytes, parsed.mappings, scope);
    expect(reopened.detectedReferences).toHaveLength(3);
    expect(reopened.skippedExisting).toHaveLength(3);
    expect(reopened.references).toHaveLength(0);
  });

  it('rejects a marker-only output without publishing candidate bytes', async () => {
    const input = await drawing();
    const scan = await scanPsIsonoteReferences(input, parsePsIsonoteTable('PS-654321.7,REST,Expected note').mappings, scope);
    const recipe: MacroRecipe = buildPsIsonoteAnnotationRecipe(scan).recipe;
    const step = recipe.steps[0];
    if (step.op !== 'place_isonote_batch') throw new Error('No planned ISO Notes.');
    step.placements[0].callout.primitives = [];
    const result = await executeMacroRecipe(recipe, { workingBytes: input, pageCount: 3, fileName: 'input.pdf', selectedPages: [] });
    expect(result.success).toBe(false);
    expect(result.logs.join(' ')).toContain('ISO Note candidate rejected');
    expect(result.finalBytes).toEqual(input);
  });
});
