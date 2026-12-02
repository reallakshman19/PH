import { describe, expect, it } from 'vitest';
import type { TextLayerItem } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import type { PsIsonoteMapping } from './psIsonoteTable';
import { versionedMarkerForOccurrence } from './psIsonoteIdentity';
import {
  buildPsIsonoteAnnotationRecipe,
  findPsIsonoteReferencesInTextItems,
  planPsIsonoteCallouts,
  type PsIsonoteScanResult,
  type PsIsonoteTextReference,
} from './psIsonoteRecipe';

const HASH_A = `sha256:${'a'.repeat(64)}`;
const HASH_B = `sha256:${'b'.repeat(64)}`;
const INPUT_HASH = `sha256:${'c'.repeat(64)}`;

const mapping: PsIsonoteMapping = {
  psNo: 'PS-1234.5',
  family: 'Guide',
  isonote: 'REST(6kN), GUIDE [Gap=10mm] (8kN)',
  sourceRow: 2,
};

function textItem(id: string, text: string, x: number, y: number, width: number): TextLayerItem {
  return { id, text, x, y, width, height: 10, fontSize: 9 };
}

function reference(
  psNo: string,
  y: number,
  mappingOverride: PsIsonoteMapping = mapping,
  mappingHash = HASH_A,
  occurrenceId = HASH_B,
): PsIsonoteTextReference {
  return {
    psNo,
    pageNumber: 1,
    rect: { x: 100, y, width: 60, height: 12 },
    mapping: mappingOverride,
    mappingHash,
    occurrenceId,
    existingMarkerState: 'none',
    rawMatchedText: psNo,
    matchMethod: 'exact',
    textItemCount: 1,
  };
}

function scan(references: PsIsonoteTextReference[]): PsIsonoteScanResult {
  return {
    inputSha256: INPUT_HASH,
    references,
    detectedReferences: references,
    missingPsNumbers: [],
    skippedExisting: [],
    staleExisting: [],
    legacyExisting: [],
    scannedPages: [1],
    pageDimensions: { 1: { width: 595, height: 842 } },
  };
}

describe('psIsonoteRecipe', () => {
  it('finds a PS number split across PDF text items and retains evidence', () => {
    const items = [
      textItem('a', 'PS', 100, 200, 12),
      textItem('b', '-', 112, 200, 4),
      textItem('c', '1234', 116, 200, 24),
      textItem('d', '.5', 140, 200, 8),
    ];

    const references = findPsIsonoteReferencesInTextItems(
      items,
      [mapping],
      3,
      new Map([[mapping.psNo, HASH_A]]),
    );

    expect(references).toHaveLength(1);
    expect(references[0]).toMatchObject({
      psNo: 'PS-1234.5',
      pageNumber: 3,
      rect: { x: 100, y: 200, width: 48, height: 10 },
      mappingHash: HASH_A,
      matchMethod: 'joined-text-items',
      textItemCount: 4,
    });
    expect(references[0].rawMatchedText).toContain('1234');
  });

  it('classifies a canonical single-item PS number as exact', () => {
    const references = findPsIsonoteReferencesInTextItems(
      [textItem('a', 'PS-1234.5', 20, 30, 60)],
      [mapping],
      1,
      new Map([[mapping.psNo, HASH_A]]),
    );

    expect(references[0]).toMatchObject({
      rawMatchedText: 'PS-1234.5',
      matchMethod: 'exact',
      textItemCount: 1,
    });
  });

  it('classifies a Unicode dash variant as normalized rather than exact', () => {
    const references = findPsIsonoteReferencesInTextItems(
      [textItem('a', 'PS–1234.5', 20, 30, 60)],
      [mapping],
      1,
      new Map([[mapping.psNo, HASH_A]]),
    );

    expect(references[0].matchMethod).toBe('normalized');
  });

  it('ignores PS numbers that are absent from the mapping table', () => {
    const items = [textItem('a', 'PS-9999.1', 20, 30, 60)];
    expect(findPsIsonoteReferencesInTextItems(items, [mapping], 1)).toEqual([]);
  });

  it('plans a nearby callout and writes a versioned occurrence marker without a searchable PS prefix', () => {
    const detectedReference = reference(mapping.psNo, 180);
    const result = scan([detectedReference]);

    const planned = planPsIsonoteCallouts(result, { noteWidth: 210, placement: 'right' });
    expect(planned).toHaveLength(1);
    expect(planned[0].box.x).toBeGreaterThan(150);
    expect(planned[0].box.width).toBe(210);

    const { recipe, callouts } = buildPsIsonoteAnnotationRecipe(result, {
      noteWidth: 210,
      includeFamily: true,
    });

    expect(callouts).toHaveLength(1);
    expect(recipe.steps).toMatchObject([{
      op: 'place_isonote_batch',
      placements: [{ pageNumber: 1, callout: { box: { width: 210 } }, mappingHash: HASH_A }],
    }]);
    expect(JSON.stringify(recipe.steps[0])).toContain('REST(6kN)');
    const markerText = versionedMarkerForOccurrence(callouts[0]);
    expect(markerText).toContain(`PDFHUBISONOTE[v3|1234.5|${HASH_A}|${HASH_B}|`);
    expect(markerText).not.toContain('|PS-1234.5|');
  });

  it('moves colliding callouts apart on the same page', () => {
    const first = reference(mapping.psNo, 180);
    const secondMapping = { ...mapping, psNo: 'PS-1234.6' };
    const second = reference(secondMapping.psNo, 182, secondMapping, HASH_B, HASH_A);

    const planned = planPsIsonoteCallouts(scan([first, second]), { noteWidth: 210 });
    expect(planned).toHaveLength(2);
    expect(planned[0].box.y).not.toBe(planned[1].box.y);
  });

  it('formats callout HTML with Tag and ISO Note including confidence shorthand', () => {
    const confMapping: PsIsonoteMapping = {
      psNo: 'PS-11168.8',
      family: 'Remove Guide',
      isonote: ':/PS-11168.8 Remove Guide',
      confidence: 'HIGH',
      sourceRow: 5,
    };
    const detected = reference('PS-11168.8', 200, confMapping);
    const result = scan([detected]);
    const { callouts } = buildPsIsonoteAnnotationRecipe(result, { includeFamily: true });
    const callout = callouts[0].professionalModel!;
    expect(callout.tag).toContain('Tag: Remove Guide');
    expect(callout.note).toContain('ISO Note: :/PS-11168.8 Remove Guide');
  });

  it('matches unmatched supports via pipe line designation stem when tolerant matching is enabled', () => {
    const pldMapping: PsIsonoteMapping = {
      psNo: 'PS-9999.1',
      isonote: 'SPRING HANGER (C=H)',
      pipeLineDesignation: '/ASIM-1835-6"-W8810193-33421',
      pipeLineStem: '8810193',
      sourceRow: 10,
    };
    const items = [
      textItem('a', 'SOME CAD TITLE', 50, 500, 100),
      textItem('b', 'LINE NO 6"-P8810193-33421-PP', 200, 300, 150),
    ];

    const stemReferences = findPsIsonoteReferencesInTextItems(
      items,
      [pldMapping],
      1,
      new Map(),
      { tolerance: 'stem' }
    );
    expect(stemReferences).toHaveLength(1);
    expect(stemReferences[0].matchMethod).toBe('pipe-line-stem');
    expect(stemReferences[0].psNo).toBe('PS-9999.1');

    const exactReferences = findPsIsonoteReferencesInTextItems(
      items,
      [pldMapping],
      1,
      new Map(),
      { tolerance: 'exact' }
    );
    expect(exactReferences).toHaveLength(0);
  });
});
