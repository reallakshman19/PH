import {describe,it,expect} from 'vitest';
import {OPS} from 'pdfjs-dist';
import {hasLaterNativePaint} from './nativeTextVisibility';
describe('native later paint evidence',()=>{
 it('requests review for fill after text but not a background painted first',()=>{
  expect(hasLaterNativePaint({fnArray:[OPS.showText,OPS.fill]})).toBe(true);
  expect(hasLaterNativePaint({fnArray:[OPS.fill,OPS.showText]})).toBe(false);
 });
 it('requests review for image after text without claiming visibility',()=>{
  expect(hasLaterNativePaint({fnArray:[OPS.showText,OPS.paintImageXObject]})).toBe(true);
  expect(hasLaterNativePaint({fnArray:[OPS.showText,OPS.endText]})).toBe(false);
 });
});
