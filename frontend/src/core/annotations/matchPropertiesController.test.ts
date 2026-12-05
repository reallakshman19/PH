import { beforeEach, describe, expect, it } from 'vitest';
import { useAnnotationStore } from './store';
import { useSessionStore } from '../session/store';
import { beginMatchProperties, cancelMatchProperties, copyAnnotationProperties, handleMatchPropertiesPick, handleMatchPropertiesTargets, pasteAnnotationProperties, useMatchProperties } from './matchPropertiesController';
import type { PdfAnnotation } from './types';

const item = (id: string, pageNumber: number, borderColor: string): PdfAnnotation => ({
  id, type: 'line', pageNumber, rect: { x: 10, y: 20, width: 30, height: 40 },
  createdAt: 1, updatedAt: 1, data: { borderColor, points: [0, 1, 2, 3] },
});
describe('annotation property interaction', () => {
  beforeEach(() => {
    cancelMatchProperties();
    useMatchProperties.setState({ clipboard: null });
    useSessionStore.getState().clearDocument();
    useSessionStore.getState().setDocumentKey('match-doc');
    useAnnotationStore.setState({ nativeIntegrity: { status: 'COMPLETE', documentKey: 'match-doc' }, hydratedDocumentKey: 'match-doc' });
    useAnnotationStore.getState().setAnnotations([item('source', 1, '#ff0000'), item('target', 2, '#0000ff'), item('other', 2, '#00ff00')]);
  });
  it('uses a preselected source and applies a group of destinations across pages', async () => {
    useAnnotationStore.getState().setSelection(['source']);
    beginMatchProperties(['borderColor']);
    expect(useMatchProperties.getState().phase).toBe('targets');
    expect(handleMatchPropertiesTargets(['source', 'target', 'other'])).toBe(true);
    await Promise.resolve();
    expect(useAnnotationStore.getState().annotations.map(a => a.data.borderColor)).toEqual(['#ff0000', '#ff0000', '#ff0000']);
    expect(useAnnotationStore.getState().annotations[1].data.points).toEqual([0, 1, 2, 3]);
    cancelMatchProperties();
    expect(handleMatchPropertiesPick('target')).toBe(false);
  });
  it('copies properties independently of the object clipboard', async () => {
    useAnnotationStore.getState().setSelection(['source']);
    expect(copyAnnotationProperties()).toBe(true);
    useAnnotationStore.getState().setSelection(['target']);
    expect(await pasteAnnotationProperties()).toBe(true);
    expect(useAnnotationStore.getState().annotations[1].data.borderColor).toBe('#ff0000');
    expect(useMatchProperties.getState().clipboard?.properties.points).toBeUndefined();
  });
});
