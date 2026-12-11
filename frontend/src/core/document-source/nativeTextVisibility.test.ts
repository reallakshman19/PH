import {describe,it,expect} from 'vitest';
import {OPS} from 'pdfjs-dist';
import {hasLaterNativePaint,hasNonPaintingNativeText} from './nativeTextVisibility';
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

it('requests raster recognition only when non-painting mode actually shows text',()=>{
 const mode=OPS.setTextRenderingMode,show=OPS.showText;
 expect(hasNonPaintingNativeText({fnArray:[mode,show],argsArray:[[3],[]]})).toBe(true);
 expect(hasNonPaintingNativeText({fnArray:[mode,show],argsArray:[[7],[]]})).toBe(true);
 expect(hasNonPaintingNativeText({fnArray:[OPS.save,mode,OPS.restore,show],argsArray:[[],[3],[],[]]})).toBe(false);
 expect(hasNonPaintingNativeText({fnArray:[mode,show],argsArray:[[0],[]]})).toBe(false);
});
