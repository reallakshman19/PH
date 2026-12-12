import { describe, expect, it } from 'vitest';
import {
  determineFallbackPsm,
  determinePrimaryPsm,
  REGION_SEGMENTATION_CHOICES,
  resolveRegionSegmentation,
  selectBestRecognitionPass,
  shouldTriggerMultiPass,
  TESSERACT_PSM,
} from '../tesseractPsmStrategy';

describe('tesseractPsmStrategy', () => {
  it('determines PSM 3 for full document page by default', () => {
    const psm = determinePrimaryPsm({
      width: 595,
      height: 842,
      isRegionCrop: false,
    });
    expect(psm).toBe(TESSERACT_PSM.AUTO); // '3'
  });

  it('determines PSM 11 for engineering/cad profile', () => {
    const psm = determinePrimaryPsm({
      width: 1000,
      height: 800,
      profileId: 'engineering-cad',
    });
    expect(psm).toBe(TESSERACT_PSM.SPARSE_TEXT); // '11'
  });

  it('determines PSM 7 for wide single-line region crop', () => {
    const psm = determinePrimaryPsm({
      width: 200,
      height: 25,
      isRegionCrop: true,
    });
    expect(psm).toBe(TESSERACT_PSM.SINGLE_LINE); // '7'
  });

  it('determines PSM 8 for small single-word region crop', () => {
    const psm = determinePrimaryPsm({
      width: 60,
      height: 20,
      isRegionCrop: true,
    });
    expect(psm).toBe(TESSERACT_PSM.SINGLE_WORD); // '8'
  });

  it('determines PSM 3 for standard block region crop', () => {
    const psm = determinePrimaryPsm({
      width: 200,
      height: 150,
      isRegionCrop: true,
    });
    expect(psm).toBe(TESSERACT_PSM.AUTO); // '3'
  });

  it('honors user preferred PSM override', () => {
    const psm = determinePrimaryPsm({
      width: 200,
      height: 25,
      userPreferredPsm: '4',
    });
    expect(psm).toBe('4');
  });

  it('triggers multi-pass when words count is zero or confidence is low', () => {
    expect(
      shouldTriggerMultiPass({
        wordsCount: 0,
        averageConfidence: 0,
        primaryPsm: '3',
        multiPassEnabled: true,
      }),
    ).toBe(true);

    expect(
      shouldTriggerMultiPass({
        wordsCount: 5,
        averageConfidence: 35,
        primaryPsm: '3',
        multiPassEnabled: true,
      }),
    ).toBe(true);

    expect(
      shouldTriggerMultiPass({
        wordsCount: 5,
        averageConfidence: 85,
        primaryPsm: '3',
        multiPassEnabled: true,
      }),
    ).toBe(false);

    expect(
      shouldTriggerMultiPass({
        wordsCount: 0,
        averageConfidence: 0,
        primaryPsm: '3',
        multiPassEnabled: false,
      }),
    ).toBe(false);
  });

  it('determines appropriate fallback PSM', () => {
    expect(determineFallbackPsm(TESSERACT_PSM.AUTO, false)).toBe(TESSERACT_PSM.SPARSE_TEXT);
    expect(determineFallbackPsm(TESSERACT_PSM.SPARSE_TEXT, false)).toBe(TESSERACT_PSM.AUTO);
    expect(determineFallbackPsm(TESSERACT_PSM.SINGLE_LINE, true)).toBe(TESSERACT_PSM.AUTO);
    expect(determineFallbackPsm(TESSERACT_PSM.AUTO, true)).toBe(TESSERACT_PSM.SINGLE_BLOCK);
  });

  it('selects best recognition pass', () => {
    // Zero words vs non-zero words
    expect(
      selectBestRecognitionPass(
        { wordsCount: 0, averageConfidence: 0 },
        { wordsCount: 3, averageConfidence: 60 },
      ),
    ).toBe('B');

    // Higher composite score
    expect(
      selectBestRecognitionPass(
        { wordsCount: 5, averageConfidence: 50 },
        { wordsCount: 8, averageConfidence: 75 },
      ),
    ).toBe('B');

    expect(
      selectBestRecognitionPass(
        { wordsCount: 10, averageConfidence: 90 },
        { wordsCount: 2, averageConfidence: 40 },
      ),
    ).toBe('A');
  });
});

describe('explicit region-only segmentation',()=>{
 const region={isRegionCrop:true,width:60,height:20};
 it('CF1 exposes all five actual text-producing modes',()=>expect(REGION_SEGMENTATION_CHOICES.map(c=>c.value)).toEqual(['3','6','7','8','11']));
 it('CF2 passes every explicit region selection through existing strategy',()=>{for(const {value} of REGION_SEGMENTATION_CHOICES)expect(determinePrimaryPsm({...region,userPreferredPsm:resolveRegionSegmentation(value,true)})).toBe(value);});
 it('CF3 does not apply an override to a full page',()=>{for(const {value} of REGION_SEGMENTATION_CHOICES)expect(resolveRegionSegmentation(value,false)).toBeUndefined();});
 it('CF4 rejects non-text and unsupported modes',()=>{for(const value of ['0','1','2','4','5','9','10','12','13',6,null,undefined,'other'])expect(resolveRegionSegmentation(value,true)).toBeUndefined();});
 it('CF5 auto choice preserves existing region geometry',()=>expect(determinePrimaryPsm({...region,userPreferredPsm:resolveRegionSegmentation('',true)})).toBe('8'));
 it('GF1 existing full-page policy and profile are unchanged',()=>expect(determinePrimaryPsm({isRegionCrop:false,width:612,height:792,userPreferredPsm:resolveRegionSegmentation('6',false)})).toBe('3'));
 it('GF2 independent cell selections do not mutate choices or later defaults',()=>{const before=JSON.stringify(REGION_SEGMENTATION_CHOICES);resolveRegionSegmentation('7',true);resolveRegionSegmentation('11',true);expect(JSON.stringify(REGION_SEGMENTATION_CHOICES)).toBe(before);expect(resolveRegionSegmentation(undefined,true)).toBeUndefined();});
});
