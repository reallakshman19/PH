import { beforeEach, describe, expect, it } from 'vitest';
import { ANNOTATION_TYPES, CAD_ANNOTATION_TYPES } from './annotationTypes';
import {
  getAnnotationDefaultFields,
  newAnnotationToolData,
  readAnnotationDefaultProperties,
  resetAnnotationToolDefaults,
  saveAnnotationToolDefaults,
  setAnnotationToolKeepSelected,
  supportsAnnotationRepeat,
  useAnnotationToolPreferences,
} from './toolPreferences';

describe('annotation tool preferences', () => {
  beforeEach(() => {
    useAnnotationToolPreferences.setState({ tools: {} });
  });

  it('covers every registered annotation type and leaves engineering objects in their own workflows', () => {
    const engineeringOnly = CAD_ANNOTATION_TYPES.filter((type) => type !== 'perimeter-takeoff');
    for (const type of ANNOTATION_TYPES) {
      const canRepeat = !engineeringOnly.some((excluded) => excluded === type);
      expect(supportsAnnotationRepeat(type), type).toBe(canRepeat);
      expect(getAnnotationDefaultFields(type).length > 0, type).toBe(canRepeat && type !== 'redaction');
    }
    expect(supportsAnnotationRepeat('ocr-region')).toBe(false);
    expect(supportsAnnotationRepeat('select')).toBe(false);
  });

  it('saves only supported style values and keeps repeat settings independent', async () => {
    await setAnnotationToolKeepSelected('arrow', true);
    await saveAnnotationToolDefaults('arrow', {
      borderColor: '#3040A0',
      borderWidth: 3,
      borderStyle: 'dashed',
      lineStartCap: 'circle',
      lineEndCap: 'square',
      opacity: 0.6,
      backgroundColor: '#eeeeee',
      text: 'Existing review',
      points: [100, 80, 300, 200],
      isPipeRun: true,
      locked: true,
      dimensionUnit: 'mm',
    }, false);

    expect(newAnnotationToolData('arrow', { points: [0, 0, 40, 25], lineEndCap: 'arrow' })).toEqual({
      points: [0, 0, 40, 25],
      borderColor: '#3040a0',
      borderWidth: 3,
      borderStyle: 'dashed',
      lineStartCap: 'circle',
      lineEndCap: 'square',
      opacity: 0.6,
    });
    expect(newAnnotationToolData('line', { borderColor: '#111827' })).toEqual({ borderColor: '#111827' });
    await resetAnnotationToolDefaults('arrow');
    expect(newAnnotationToolData('arrow', { lineEndCap: 'arrow' })).toEqual({ lineEndCap: 'arrow' });
    expect(useAnnotationToolPreferences.getState().tools.arrow?.keepSelected).toBe(true);
  });

  it('filters unusable values even when they came from browser storage', () => {
    expect(readAnnotationDefaultProperties('textbox', {
      backgroundColor: 'transparent',
      borderColor: 'url(example)',
      borderWidth: Infinity,
      opacity: -1,
      fontSize: 24,
      fontWeight: 'bold',
      fontStyle: 'italic',
      fontFamily: 'Times New Roman',
      textAlign: 'center',
      autoSize: false,
      leaders: [{ id: 'not-style', anchor: { x: 1, y: 2 } }],
    })).toEqual({
      backgroundColor: 'transparent',
      fontSize: 24,
      fontWeight: 'bold',
      fontStyle: 'italic',
      fontFamily: 'Times New Roman, Times, serif',
      textAlign: 'center',
      autoSize: false,
    });
    expect(readAnnotationDefaultProperties('redaction', { backgroundColor: '#ff0000', opacity: 0 })).toEqual({});
  });

  it('reuses an attached note color without reusing its text or anchor', async () => {
    await saveAnnotationToolDefaults('sticky-note', {
      backgroundColor: '#113366',
      text: 'Old note',
      attachedSelectionRect: { x: 1, y: 2, width: 3, height: 4 },
    }, false);
    expect(newAnnotationToolData('sticky-note', { text: 'New note' })).toEqual({
      backgroundColor: '#113366', borderColor: '#113366', text: 'New note',
    });
    expect(newAnnotationToolData('comment', { text: 'New comment' })).toEqual({ text: 'New comment' });
  });

  it('validates opt-in stamp wording using the same font as PDF export', async () => {
    await saveAnnotationToolDefaults('stamp', { text: 'REVIEWED', fontSize: 17 }, true);
    expect(newAnnotationToolData('stamp', { text: 'APPROVED' })).toEqual({ text: 'REVIEWED', fontSize: 17 });
    await expect(saveAnnotationToolDefaults('stamp', { text: 'Secret \u{1f511}', fontSize: 14 }, true))
      .rejects.toThrow(/font does not support/);
    await expect(saveAnnotationToolDefaults('stamp', { text: 'W'.repeat(40), fontSize: 17 }, true))
      .rejects.toThrow(/fit the default stamp/);
    expect(newAnnotationToolData('stamp', { text: 'APPROVED' }).text).toBe('REVIEWED');
    await saveAnnotationToolDefaults('stamp', { text: 'Project-specific text', fontSize: 16 }, false);
    expect(newAnnotationToolData('stamp', { text: 'APPROVED' })).toEqual({ text: 'APPROVED', fontSize: 16 });
  });
});
