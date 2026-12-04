import { describe, expect, it } from 'vitest';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import { guidedRegionIntent } from '../guidedRegionOcr';
import { planOcrArea, planRuledTableArea } from '../ocrAreaProcessing';
import { createOcrExecutionPolicy } from '../ocrExecutionPolicy';
import { createOcrRegion } from '../ocrRegionModel';

const sourceRegion:SourceRegion={
  id:'region-12345678-1234-1234-1234-123456789abc',pageNumber:2,name:'Scan selection',
  rect:{x:25,y:35,width:100,height:50},view:'unknown',scale:'unknown',lines:'unknown',
};
const pdfBounds={x:145,y:230,width:50,height:100};
const processing=createOcrExecutionPolicy({rasterScale:2.5,preprocessing:{mode:'contrast'},domainLexicon:'engineering'});
const owner='same-document';

describe('source OCR shares the working-area processing plan',()=>{
  it('adapts legacy low contrast and uses the same crop treatment as the working area',()=>{
    const source=guidedRegionIntent({...sourceRegion,ocrProfile:'low-contrast'},pdfBounds,owner);
    const working=createOcrRegion({
      id:'ocr-target',pageIndex:1,bbox:pdfBounds,documentFingerprint:owner,mode:'text',
      imageCleanup:'faint',geometryProvenance:'pdf-user-space-v2',
    });
    expect(source.bbox).toEqual(pdfBounds);
    expect(source.pageIndex).toBe(1);
    const plan=planOcrArea(source,processing,'clean-scan');
    expect(plan).toEqual(planOcrArea(working,processing,'clean-scan'));
    expect(plan.raster.preprocessing).toMatchObject({mode:'sauvola',sauvolaWindowRadius:35});
    expect(plan.raster.maxCanvasPixels).toBeLessThanOrEqual(4_000_000);

    const optedOut=guidedRegionIntent({...sourceRegion,ocrProfile:'low-contrast',imageCleanup:'none'},pdfBounds,owner);
    expect(planOcrArea(optedOut,processing,'clean-scan').raster.preprocessing).toEqual({mode:'none'});
    expect(planOcrArea(source,processing,'clean-scan')).toEqual(plan);
  });

  it('routes an equation to original pixels by default and keeps grid input separate from cell cleanup',()=>{
    const equation=guidedRegionIntent({...sourceRegion,ocrProfile:'equation'},pdfBounds,owner);
    expect(equation).toMatchObject({mode:'review',exportMark:'equation'});
    expect(planOcrArea(equation,processing,'clean-scan')).toMatchObject({
      raster:{preprocessing:{mode:'none'}},recognition:{domainLexicon:'none'},
    });
    const table=guidedRegionIntent({...sourceRegion,ocrProfile:'ruled-table',imageCleanup:'sauvola'},pdfBounds,owner);
    expect(planRuledTableArea(table,processing,'clean-scan')).toMatchObject({
      raster:{preprocessing:{mode:'none'}},cellPreprocessing:{mode:'sauvola'},
    });
    expect(processing.preprocessing).toEqual({mode:'contrast'});
  });
});
