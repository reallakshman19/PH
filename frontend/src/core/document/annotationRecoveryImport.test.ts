import { describe, it, expect } from 'vitest';
import { planAnnotationRecoveryImport } from './annotationRecoveryImport';
import type { PdfAnnotation } from '@/core/annotations/types';

const note: PdfAnnotation = { id: 'source', type: 'comment', pageNumber: 1,
  rect: { x: 2, y: 3, width: 40, height: 20 }, data: { text: 'Original' }, createdAt: 1, updatedAt: 1 };
const file = (annotations: unknown[]) => ({ format: 'docplane-annotation-recovery-v1', documentKey: 'revision',
  annotations, nativeDeletionTombstones: [{ commandId: 'untrusted' }] });
const options = { documentKey: 'revision', pageCount: 1, current: [note], createId: () => 'new-id' };
describe('portable annotation recovery', () => {
  it('recovers independent edits, never applies native deletion or source identity', () => {
    const draft = { ...note, data: { text: 'Pending', nativeSourceRef: '10 0 R',
      nativeEditProvenance: { commandId: 'untrusted' }, nativeOriginalName: 'source' } };
    const result = planAnnotationRecoveryImport(file([note, draft, draft]), options);
    expect(result.additions).toHaveLength(1);
    expect(result.additions[0]).toMatchObject({ id: 'new-id', data: { text: 'Pending' } });
    expect(result.additions[0].data.nativeSourceRef).toBeUndefined();
    expect(result.additions[0].data.nativeEditProvenance).toBeUndefined();
    expect(result.nativeCopies).toBe(1);
    expect(result.unresolved).toBe(1);
    expect(note.data.text).toBe('Original');
  });
  it('recovers later disputed drafts and all portable leader branches without source identity', () => {
    const callout = {...note,type:'callout',data:{text:'Later version',leaders:[
      {id:'one',anchor:{x:3,y:4},knee:{x:5,y:6},arrowHead:'open'},
      {id:'two',anchor:{x:8,y:9},nativeSourceRef:'foreign'},
    ]}};
    const dispute = {documentKey:'revision',annotations:[callout]};
    const result=planAnnotationRecoveryImport({...file([]),disputedDrafts:[dispute,dispute]},options);
    expect(result.additions).toHaveLength(1);
    expect(result.additions[0].data.leaders).toEqual([
      {id:'one',anchor:{x:3,y:4},knee:{x:5,y:6},arrowHead:'open'},
      {id:'two',anchor:{x:8,y:9}},
    ]);
  });
  it('retains unsupported records and rejects mismatched revision geometry', () => {
    expect(planAnnotationRecoveryImport(file([{ ...note, pageNumber: 5 }, { ...note, type: 'stamp' }]), options).unresolved).toBe(3);
    expect(() => planAnnotationRecoveryImport(file([note]), { ...options, documentKey: 'other' })).toThrow(/matching original PDF/);
  });
});
