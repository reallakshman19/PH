import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOcrEngineRegistry } from '../engines/ocrEngineRegistry';
import { createOcrProjectPayload, readOcrProjectPayloadFromZip, writeOcrProjectPayloadToZip } from '../ocrProjectCodec';
import { createOcrProjectPayloadFromStore, hydrateOcrStoreFromProjectPayload } from '../ocrHydrationBridge';
import { TEST_OCR_NOTICE, UNVERIFIED_OCR_NOTICE } from '../ocrOutputPolicy';
import { exportSearchableOcrPdf } from '../ocrSearchablePdfExport';
import { exportOcrToJson, exportOcrToMarkdown, exportOcrToPlainText } from '../export/ocrStructuredDocumentExporter';
import { exportOcrMarkdownZip } from '../export/ocrMarkdownZipExport';
import { convertOcrDocumentToWriterElements } from '../ocrDocumentToWriterV2';
import { useOcrStore } from '../ocrStore';
import { createOcrRegion } from '../ocrRegionModel';
import { runOcrRegion } from '../ocrRegionRunner';
import { runOcrJob } from '../ocrJobRunner';
import type { OcrDocumentResult } from '../types';

const doc=(engineId:string):OcrDocumentResult=>({
  documentFingerprint:'source-one',createdAt:'2026-12-03T00:00:00Z',engineId,profileId:'clean-scan',pages:[],diagnostics:[],
});
const region=createOcrRegion({id:'area-1',documentFingerprint:'source-one',pageIndex:0,bbox:{x:10,y:10,width:20,height:20},mode:'text'});

describe('production OCR admission',()=>{
  afterEach(()=>{vi.unstubAllEnvs();useOcrStore.getState().clearOcr();});

  it('does not register mock in a production runtime or run it via an injected registry',async()=>{
    const injected=createOcrEngineRegistry();
    expect(injected.getEngine('mock')).not.toBeNull();
    vi.stubEnv('NODE_ENV','production');
    expect(createOcrEngineRegistry().listEngines().map(engine=>engine.id)).toEqual(['tesseract-js']);
    const page={pageIndex:0,width:100,height:100,imageBytes:new Uint8Array()};
    const mockRecognition=vi.spyOn(injected.getEngine('mock')!,'recognize');
    const realRecognition=vi.spyOn(injected.getEngine('tesseract-js')!,'recognize').mockRejectedValue(new Error('real engine unavailable in this test'));
    try {
      await expect(runOcrRegion({documentFingerprint:'source-one',region,page,engineId:'mock',registry:injected})).rejects.toThrow('real engine unavailable');
      const { job }=await runOcrJob({id:'run',documentFingerprint:'source-one',pages:[page],engineId:'mock',registry:injected});
      expect(job.status).toBe('failed');
      expect(mockRecognition).not.toHaveBeenCalled();
      expect(realRecognition).toHaveBeenCalled();
    } finally { mockRecognition.mockRestore(); realRecognition.mockRestore(); }
  });

  it('blocks each export and Writer conversion even if a mock result bypasses UI admission',async()=>{
    vi.stubEnv('NODE_ENV','production');
    const result=doc('mock');
    await expect(exportSearchableOcrPdf({ocrResult:result,pdfBytes:new Uint8Array()})).rejects.toThrow(TEST_OCR_NOTICE);
    await expect(exportOcrMarkdownZip({ocrResult:result} as Parameters<typeof exportOcrMarkdownZip>[0])).rejects.toThrow(TEST_OCR_NOTICE);
    for(const output of [exportOcrToMarkdown,exportOcrToJson,exportOcrToPlainText,convertOcrDocumentToWriterElements]) {
      expect(()=>output(result)).toThrow(TEST_OCR_NOTICE);
    }
    const relabeled={...doc('tesseract-js'),diagnostics:[{level:'info',code:'MOCK_ENGINE_USED',message:'fixture'}]} satisfies OcrDocumentResult;
    expect(()=>exportOcrToPlainText(relabeled)).toThrow(TEST_OCR_NOTICE);
  });

  it('quarantines archived test output without losing the marked region or blocking project save',async()=>{
    const zip=new JSZip();
    const original=createOcrProjectPayload({documentFingerprint:'source-one',result:doc('mock'),regions:[region]});
    await writeOcrProjectPayloadToZip(zip,original);
    vi.stubEnv('NODE_ENV','production');
    const payload=await readOcrProjectPayloadFromZip(zip);
    const result=hydrateOcrStoreFromProjectPayload({payload,expectedDocumentFingerprint:'source-one'});
    expect(result.restored).toBe(true);
    expect(result.result).toBeNull();
    expect(result.regions.map(item=>item.id)).toEqual(['area-1']);
    expect(useOcrStore.getState()).toMatchObject({admissionNotice:TEST_OCR_NOTICE,correctedResult:null,searchIndex:null});
    const saved=createOcrProjectPayloadFromStore({documentFingerprint:'source-one'});
    expect(saved.result).toBeNull();
    expect(saved.regions).toMatchObject([{id:'area-1'}]);
    const reSaved=new JSZip();
    await writeOcrProjectPayloadToZip(reSaved,original);
    expect(JSON.parse(await reSaved.file('ocr/result.json')!.async('text'))).toBeNull();
    expect((await readOcrProjectPayloadFromZip(reSaved))?.regions).toMatchObject([{id:'area-1'}]);
  });

  it('checks saved result identity before normalization and still opens the verified archive',async()=>{
    const zip=new JSZip();
    const valid=createOcrProjectPayload({documentFingerprint:'source-one',result:doc('tesseract-js'),regions:[region]});
    await writeOcrProjectPayloadToZip(zip,valid);
    vi.stubEnv('NODE_ENV','production');
    const real=await readOcrProjectPayloadFromZip(zip);
    expect(hydrateOcrStoreFromProjectPayload({payload:real,expectedDocumentFingerprint:'source-one'}).result?.engineId).toBe('tesseract-js');
    zip.file('ocr/result.json',JSON.stringify({...valid.result,documentFingerprint:'wrong-pdf'}));
    const wrong=await readOcrProjectPayloadFromZip(zip);
    expect(hydrateOcrStoreFromProjectPayload({payload:wrong,expectedDocumentFingerprint:'source-one'}).result).toBeNull();
    expect(useOcrStore.getState().admissionNotice).toBe(UNVERIFIED_OCR_NOTICE);
  });
});
