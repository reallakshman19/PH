import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { macroRegistry, type MacroMutableState } from '../registry';
import './appearance-ops';
import { writeNativePdfAnnotations } from '@/core/pdf-annotations/nativeAnnotationWriter';
import { readNativePdfAnnotations } from '@/core/pdf-annotations/nativeAnnotationReader';
import type { PdfAnnotation } from '@/core/annotations/types';
describe('replace annotation properties macro', () => {
  it('changes only matching annotations on selected pages and emits isolated bytes', async () => {
    const doc = await PDFDocument.create(); doc.addPage([200, 200]); doc.addPage([200, 200]);
    const items: PdfAnnotation[] = [1, 2].map(pageNumber => ({ id: 'line-' + pageNumber, pageNumber, type: 'line', rect: { x: 20, y: 20, width: 60, height: 60 }, data: { points: [10, 10, 50, 50], coordinateSpace: 'rect-local', borderColor: '#ff0000', borderWidth: 2 }, createdAt: 1, updatedAt: 1 }));
    const original = (await writeNativePdfAnnotations(await doc.save(), items)).bytes;
    const state: MacroMutableState = { workingBytes: original, pageCount: 2, selectedPages: [2], currentPage: 1, logs: [], outputFiles: [], templateVars: {} };
    const result = await macroRegistry.execute({ op: 'replace_annotation_properties', selector: { mode: 'selected' }, rules: [{ field: 'borderColor', find: '#ff0000', replace: '#0000ff' }] }, { workingBytes: original, pageCount: 2, selectedPages: [2], fileName: 'sample.pdf' }, state);
    expect(result.status).toBe('success');
    const effect = result.sideEffects.find(e => e.type === 'bytes_updated');
    expect(effect?.type).toBe('bytes_updated');
    if (effect?.type !== 'bytes_updated') throw Error('missing output bytes');
    expect((await readNativePdfAnnotations(effect.bytes)).annotations.map(a => a.data.borderColor)).toEqual(['#ff0000', '#0000ff']);
    expect((await readNativePdfAnnotations(original)).annotations.map(a => a.data.borderColor)).toEqual(['#ff0000', '#ff0000']);
  });
});
