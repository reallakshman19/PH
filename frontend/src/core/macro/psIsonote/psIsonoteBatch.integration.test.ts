// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { executeMacroRecipe } from '../executor';
import { buildDefaultStep } from '../schema/opSchema';
import { parsePsIsonoteTable } from './psIsonoteTable';
import {resolveFindTagMappings} from './workflowFindTag';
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
    expect(step.placements).toEqual([]);
    expect(step.findTag).toBeDefined();
    step.findTag!.rows=[{find:'VALVE-12A',label:'Review',note:'Inspect bonnet'}];
    const result = await executeMacroRecipe(
      { id: 'schema-default-batch', name: 'Default batch', steps: [step] },
      { workingBytes: input, pageCount: 3, fileName: 'input.pdf', selectedPages: [] },
    );
    expect(result.success,result.logs.join('\n')).toBe(true);
    expect(result.logs.join('\n')).toContain('Placed and verified 1 callout(s).');
    const scan=await scanPsIsonoteReferences(result.finalBytes,resolveFindTagMappings(step.findTag!).mappings,scope);
    expect(scan.skippedExisting).toHaveLength(1);
    expect(scan.references).toHaveLength(0);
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
    expect(recipe.name).toBe('Find and Tag');
    expect(recipe.steps.map(({ op }) => op)).toEqual(['place_isonote_batch']);
    const load = vi.spyOn(PDFDocument, 'load');
    const save = vi.spyOn(PDFDocument.prototype, 'save');
    const draw = vi.spyOn(PdfEditAdapter, 'drawTextOnPages');
    let result;
    try {
      result = await executeMacroRecipe(recipe, { workingBytes: input, pageCount: 3, fileName: 'input.pdf', selectedPages: [] });
      expect(result.logs).toContain('Placed and verified 3 callout(s).');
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
    expect(result.logs.join(' ')).toContain('Find and Tag output did not verify');
    expect(result.finalBytes).toEqual(input);
  });

  it('retains usable callouts in a mixed batch with a malformed placement',async()=>{
    const input=await drawing();const scan=await scanPsIsonoteReferences(input,parsePsIsonoteTable('VALVE-12A,,Inspect valve\nPS-654321.7,REST,Expected note').mappings,scope);
    const {recipe,callouts}=buildPsIsonoteAnnotationRecipe(scan);
    const step=recipe.steps[0];if(step.op!=='place_isonote_batch')throw Error('Expected batch');
    step.placements[0].callout.primitives=[];
    const result=await executeMacroRecipe(recipe,{workingBytes:input,pageCount:3,fileName:'input.pdf',selectedPages:[]});
    expect(result.success).toBe(true);expect(result.outcome).toBe('completed_with_warnings');
    const remaining=callouts.filter(c=>c.professionalModel?.id!==step.placements[0].callout.id);
    const check=await verifyPsIsonoteOutput({outputBytes:result.finalBytes,outputDocumentKey:null,expectedPageCount:3,expectedMarkers:remaining.map(c=>({...c,visibleNoteText:c.professionalModel!.note})),requirePairedNote:true});
    expect(check.verified).toBe(true);
  });

  it.each([0, 90, 180, 270])('places and verifies literal Find callouts at accurate viewport coordinates on %i-deg rotated cropped PDFs with Unicode notes', async (angle) => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([900, 900]);
    page.setCropBox(100, 100, 700, 600);
    page.setRotation(degrees(angle));
    page.drawText('LINE-XXX-1', { x: 400, y: 380, size: 12, font });
    const input = await pdf.save();

    const parsed = parsePsIsonoteTable('"XXX", "", "Gap \u2265 10mm"');
    const scanResult = await scanPsIsonoteReferences(input, parsed.mappings, scope);
    expect(scanResult.references).toHaveLength(1);
    const { recipe, callouts } = buildPsIsonoteAnnotationRecipe(scanResult, {
      fontSize: 12, backgroundColor: '#fef3c7', borderColor: '#1d4ed8', textColor: '#991b1b',
    });
    expect(callouts[0].professionalModel?.style.fontSize).toBe(12);

    const result = await executeMacroRecipe(recipe, {
      workingBytes: input,
      pageCount: 1,
      fileName: 'rotated-cropped.pdf',
      selectedPages: [],
    });
    expect(result.success, result.logs.join('\n')).toBe(true);

    const verification = await verifyPsIsonoteOutput({
      outputBytes: result.finalBytes,
      outputDocumentKey: null,
      expectedPageCount: 1,
      requirePairedNote: true,
      expectedMarkers: callouts.map((c) => ({ ...c, visibleNoteText: c.professionalModel!.note })),
    });
    expect(verification.verified).toBe(true);

    const outLease = await PdfRendererAdapter.acquireDocument(result.finalBytes);
    try {
      const outPage = await outLease.doc.getPage(1);
      const items = await PdfRendererAdapter.getPageTextItems(outPage, 1);
      const renderedNote = items.find((it) => it.text.includes('Gap'));
      expect(renderedNote).toBeDefined();
      expect(Math.abs(renderedNote!.x - callouts[0].box.x)).toBeLessThan(30);
      expect(Math.abs(renderedNote!.y - callouts[0].box.y)).toBeLessThan(60);
      const { geometry } = await PdfRendererAdapter.extractPageVectors(outPage);
      const viewport = outPage.getViewport({ scale: 1 });
      const prefix = font.widthOfTextAtSize('LINE-', 12);
      const tagWidth = font.widthOfTextAtSize('XXX', 12);
      const [expectedX, expectedY] = viewport.convertToViewportPoint(400 + prefix + tagWidth / 2, 385);
      // The original glyphs provide an independent anchor in PDF user space.
      // Allow a small tolerance for PDF.js's proportional substring geometry.
      const leader = geometry.lines.find((line) => line.strokeColor === '#1d4ed8'
        && [line.start, line.end].some((point) =>
          Math.abs(point.x - expectedX) < 6 && Math.abs(point.y - expectedY) < 6));
      expect(leader, 'reopened leader terminates on the original target text').toBeDefined();
      expect(geometry.paths).toEqual(expect.arrayContaining([expect.objectContaining({
        fillColor: '#fef3c7', strokeColor: '#1d4ed8',
      })]));
      const ops = await outPage.getOperatorList();
      expect(JSON.stringify(ops.argsArray)).toContain('#991b1b');
      outPage.cleanup();
    } finally {
      await outLease.release();
    }
  });

  it('deduplicates duplicate overstruck CAD labels on the same page before batch verification', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([792, 612]);
    page.drawText('11-VBL-20105', { x: 200, y: 350, size: 12, font });
    page.drawText('11-VBL-20105', { x: 200, y: 350, size: 12, font });
    const input = await pdf.save();

    const parsed = parsePsIsonoteTable('"11-VBL-20105","","Check valve"');
    const scanResult = await scanPsIsonoteReferences(input, parsed.mappings, scope);
    expect(scanResult.references).toHaveLength(1);
    const { recipe } = buildPsIsonoteAnnotationRecipe(scanResult);
    const result = await executeMacroRecipe(recipe, {
      workingBytes: input,
      pageCount: 1,
      fileName: 'dup.pdf',
      selectedPages: [],
    });
    expect(result.success, result.logs.join('\n')).toBe(true);
    expect(result.logs).toContain('Placed and verified 1 callout(s).');
  });

  it('applies custom box fill/border and font colors as well as transparent box fill to exported PDFs', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([792, 612]);
    page.drawText('LINE-CLR-01', { x: 140, y: 360, size: 12, font });
    const input = await pdf.save();

    const parsed = parsePsIsonoteTable('"LINE-CLR-01","","Paint yellow fill with blue border"');
    const scanResult = await scanPsIsonoteReferences(input, parsed.mappings, scope);
    expect(scanResult.references).toHaveLength(1);

    const customBuilt = buildPsIsonoteAnnotationRecipe(scanResult, {
      backgroundColor: '#fef3c7',
      borderColor: '#1d4ed8',
      textColor: '#991b1b',
    });
    expect(customBuilt.callouts[0].professionalModel?.style).toMatchObject({
      backgroundColor: '#fef3c7',
      borderColor: '#1d4ed8',
      leaderColor: '#1d4ed8',
      textColor: '#991b1b',
    });

    const customExec = await executeMacroRecipe(customBuilt.recipe, {
      workingBytes: input,
      pageCount: 1,
      fileName: 'colored.pdf',
      selectedPages: [],
    });
    expect(customExec.success, customExec.logs.join('\n')).toBe(true);

    const customVerification = await verifyPsIsonoteOutput({
      outputBytes: customExec.finalBytes,
      outputDocumentKey: null,
      expectedPageCount: 1,
      requirePairedNote: true,
      expectedMarkers: customBuilt.callouts.map((c) => ({ ...c, visibleNoteText: c.professionalModel!.note })),
    });
    expect(customVerification.verified).toBe(true);

    const outLease = await PdfRendererAdapter.acquireDocument(customExec.finalBytes);
    try {
      const outPage = await outLease.doc.getPage(1);
      const ops = await outPage.getOperatorList();
      const serializedOps = JSON.stringify(ops.argsArray);
      expect(serializedOps).toContain('#fef3c7');
      expect(serializedOps).toContain('#1d4ed8');
      expect(serializedOps).toContain('#991b1b');
      outPage.cleanup();
    } finally {
      await outLease.release();
    }

    const transparentBuilt = buildPsIsonoteAnnotationRecipe(scanResult, {
      backgroundColor: 'transparent',
      textColor: '#065f46',
    });
    expect(transparentBuilt.callouts[0].professionalModel?.style.backgroundColor).toBe('transparent');
    const transparentExec = await executeMacroRecipe(transparentBuilt.recipe, {
      workingBytes: input,
      pageCount: 1,
      fileName: 'transparent.pdf',
      selectedPages: [],
    });
    expect(transparentExec.success, transparentExec.logs.join('\n')).toBe(true);
    const transLease = await PdfRendererAdapter.acquireDocument(transparentExec.finalBytes);
    try {
      const transPage = await transLease.doc.getPage(1);
      const ops = await transPage.getOperatorList();
      const serializedOps = JSON.stringify(ops.argsArray);
      expect(serializedOps).toContain('#065f46');
      expect(serializedOps).not.toContain('NaN');
      transPage.cleanup();
    } finally {
      await transLease.release();
    }
  });
});
