import {describe,it,expect} from 'vitest';
import {determinePrimaryPsm,TESSERACT_PSM} from './tesseractPsmStrategy';
describe('mixed-page image supplement segmentation',()=>{
  it('uses sparse segmentation without altering ordinary full-page OCR',()=>{
    const page={width:792,height:612,profileId:'clean-scan'};
    expect(determinePrimaryPsm(page)).toBe(TESSERACT_PSM.AUTO);
    expect(determinePrimaryPsm({...page,mixedImageSupplement:true})).toBe(TESSERACT_PSM.SPARSE_TEXT);
    expect(determinePrimaryPsm({...page,mixedImageSupplement:true,userPreferredPsm:'6'})).toBe('6');
  });
});
