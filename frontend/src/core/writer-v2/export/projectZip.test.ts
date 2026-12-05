import {makeArchive,regionStorageKey} from '@/core/engineering-v3/projectArchive';
import {createEditSession} from '@/core/engineering-v3/editing';
import {profileForRegion,type AcquiredRegion,type RegionResult} from '@/core/engineering-v3/contracts';
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import type { WriterDocumentMetaV2, WriterElementV2 } from '../types';
import type { WriterAssetRecordV2 } from '../persistence/indexedDbWriterStore';
import {
  exportPdfHubWriterProject,
  importPdfHubWriterProject,
} from './projectZip';
import {
  createOcrProjectPayload,
} from '../../ocr/ocrProjectCodec';
import { mockOcrEngine } from '../../ocr/engines/mockOcrEngine';
import { getOcrProfile } from '../../ocr/ocrProfiles';
import { createOcrRegion } from '../../ocr/ocrRegionModel';

async function blankPdfBytes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return doc.save();
}

function element(id: string): WriterElementV2 {
  return {
    id,
    documentFingerprint: 'doc-1',
    pageIndex: 0,
    type: 'richTextBox',
    rect: {
      x: 72,
      y: 640,
      width: 220,
      height: 72,
    },
    editorStateJson: '{"root":{"children":[]}}',
    plainText: 'Editable project text',
    assetIds: ['asset-1'],
    style: {
      zIndex: 1,
      backgroundColor: '#ffffff',
      borderColor: '#111827',
      borderWidth: 1,
      padding: 8,
      opacity: 1,
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    locked: false,
    hidden: false,
  };
}

function asset(id: string): WriterAssetRecordV2 {
  return {
    id,
    documentFingerprint: 'doc-1',
    kind: 'image',
    mimeType: 'image/png',
    dataUrl:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('DocSpace writer project ZIP', () => {
  it('round-trips source-only CAD appearance edits without changing original PDF bytes', async () => {
    const bytes=await blankPdfBytes();
    const edit={pageNumber:1,pathId:'cad-op-path-1-1',pathSha256:'sha256:'+'a'.repeat(64),x:0,y:0,hidden:false,appearance:{strokeColor:'#ff0000',strokeWidth:3}};
    const exported=await exportPdfHubWriterProject({originalPdfBytes:bytes,documentFingerprint:'doc-1',elements:[],assets:[],cadPathEdits:[edit]});
    expect(exported.manifest.cadProject?.version).toBe(3);
    const imported=await importPdfHubWriterProject(exported.bytes);
    expect(imported.manifest.cadProject?.edits).toEqual([edit]);
  });
  it('roundtrips optional V3 geometry using the existing engineering member catalog',async()=>{
    const acquired:AcquiredRegion={input:{documentId:'doc-1',revision:'doc-1',region:{id:'r',name:'R',pageNumber:1,view:'plan',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
    const base:RegionResult={acquired,profile:profileForRegion(acquired.input.region),routes:[{id:'p',kind:'centerline',sourceIds:[],curve:{kind:'line',line:{a:{x:0,y:0},b:{x:10,y:0}}}}],remainingPathIds:[],notes:[]};
    const session=createEditSession(base,{spatial:{routeLengthsMm:{p:1000}}});
    const engineeringV3=makeArchive('doc-1',new Map([[regionStorageKey(base),session]]));
    const exported=await exportPdfHubWriterProject({originalPdfBytes:await blankPdfBytes(),documentFingerprint:'doc-1',elements:[],engineeringV3});
    const zip=await JSZip.loadAsync(exported.bytes);
    expect(zip.file('engineering.json')).not.toBeNull();expect(zip.file('engineering-v3.json')).toBeNull();
    const imported=await importPdfHubWriterProject(exported.bytes);
    expect(imported.engineeringV3?.regions[0].document.base.routes).toEqual(base.routes);
    expect(imported.engineeringV3?.regions[0].document.options.spatial?.routeLengthsMm?.p).toBe(1000);
  });
  it('exports manifest with both source metadata and files map', async () => {
    const exported = await exportPdfHubWriterProject({
      originalPdfBytes: await blankPdfBytes(),
      documentFingerprint: 'doc-1',
      elements: [element('writer-1')],
      assets: [asset('asset-1')],
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });

    expect(exported.manifest.documentMode).toBe('pdfOverlay');
    expect(exported.manifest.source).toEqual({
      kind: 'pdfOverlay',
      hasOriginalPdf: true,
      originalPdfSha256: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
    });
    expect(exported.manifest.files).toEqual({
      originalPdf: 'original.pdf',
      writerElements: 'writer-elements.json',
      writerAssets: 'writer-assets.json',
      assetDirectory: 'assets/',
    });
  });

  it('exports blank manifest with source metadata and no original PDF file entry', async () => {
    const documentMeta: WriterDocumentMetaV2 = {
      documentFingerprint: 'blank-doc-1',
      mode: 'blankDocument',
      title: 'Blank Project',
      pageSetup: {
        preset: 'A4',
        width: 595.28,
        height: 841.89,
        unit: 'pt',
        marginTop: 72,
        marginRight: 72,
        marginBottom: 72,
        marginLeft: 72,
        backgroundColor: '#ffffff',
      },
      pageCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    };

    const exported = await exportPdfHubWriterProject({
      originalPdfBytes: null,
      documentFingerprint: 'blank-doc-1',
      documentMeta,
      elements: [],
      assets: [],
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });

    expect(exported.manifest.documentMode).toBe('blankDocument');
    expect(exported.manifest.source).toEqual({
      kind: 'blankDocument',
      hasOriginalPdf: false,
    });
    expect(exported.manifest.files).toEqual({
      writerElements: 'writer-elements.json',
      writerAssets: 'writer-assets.json',
      writerDocumentMeta: 'writer-document-meta.json',
      assetDirectory: 'assets/',
    });
  });

  it('exports and imports editable writer project data', async () => {
    const exported = await exportPdfHubWriterProject({
      originalPdfBytes: await blankPdfBytes(),
      documentFingerprint: 'doc-1',
      elements: [element('writer-1')],
      assets: [asset('asset-1')],
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });

    expect(exported.bytes.length).toBeGreaterThan(0);
    expect(exported.manifest.schema).toBe('pdf-hub-project');
    expect(exported.manifest.counts.writerElements).toBe(1);
    expect(exported.manifest.counts.writerAssets).toBe(1);

    const imported = await importPdfHubWriterProject(exported.bytes);

    expect(imported.manifest.documentFingerprint).toBe('doc-1');
    expect(imported.elements).toHaveLength(1);
    expect(imported.elements[0].id).toBe('writer-1');
    expect(imported.elements[0].assetIds).toEqual(['asset-1']);
    expect(imported.assets).toHaveLength(1);
    expect(imported.assets[0].id).toBe('asset-1');
    expect(imported.assets[0].dataUrl).toMatch(/^data:image\/png;base64,/);

    const pdf = await PDFDocument.load(imported.originalPdfBytes);
    expect(pdf.getPageCount()).toBe(1);
  });

  it('rewrites imported element fingerprints to project fingerprint', async () => {
    const exported = await exportPdfHubWriterProject({
      originalPdfBytes: await blankPdfBytes(),
      documentFingerprint: 'doc-final',
      elements: [
        {
          ...element('writer-1'),
          documentFingerprint: 'stale-doc',
        },
      ],
      assets: [],
    });

    const imported = await importPdfHubWriterProject(exported.bytes);

    expect(imported.elements[0].documentFingerprint).toBe('doc-final');
  });

  it('rejects swapped original PDF bytes despite valid ZIP CRC and preserves legacy warning', async () => {
    const originalPdfBytes = await blankPdfBytes();
    const exported = await exportPdfHubWriterProject({
      originalPdfBytes,
      documentFingerprint: 'doc-1',
      elements: [],
      assets: [],
    });
    const anotherPdf = await PDFDocument.create();
    anotherPdf.addPage([400, 400]);
    const alteredPdfBytes = await anotherPdf.save();

    const corruptedZip = await JSZip.loadAsync(exported.bytes);
    corruptedZip.file('original.pdf', alteredPdfBytes);
    const corruptedBytes = await corruptedZip.generateAsync({ type: 'uint8array' });
    await expect(importPdfHubWriterProject(corruptedBytes)).rejects.toThrow('source SHA-256 mismatch');

    const legacyZip = await JSZip.loadAsync(exported.bytes);
    const manifestFile = legacyZip.file('manifest.json');
    if (!manifestFile) throw new Error('Missing test manifest');
    const manifest = JSON.parse(await manifestFile.async('string')) as Record<string, unknown>;
    const source = manifest.source as Record<string, unknown>;
    delete source.originalPdfSha256;
    legacyZip.file('manifest.json', JSON.stringify(manifest));
    const legacy = await importPdfHubWriterProject(await legacyZip.generateAsync({ type: 'uint8array' }));
    expect(legacy.compatibilityWarnings).toContain(
      'Legacy Writer project source PDF has no SHA-256 integrity record (unverified source bytes).',
    );
  });

  it('rejects invalid source checksum metadata before importing', async () => {
    const exported = await exportPdfHubWriterProject({
      originalPdfBytes: await blankPdfBytes(),
      documentFingerprint: 'doc-1',
      elements: [],
    });
    const zip = await JSZip.loadAsync(exported.bytes);
    const file = zip.file('manifest.json');
    if (!file) throw new Error('Missing test manifest');
    const manifest = JSON.parse(await file.async('string'));
    manifest.source.originalPdfSha256 = 'sha256:invalid';
    zip.file('manifest.json', JSON.stringify(manifest));
    await expect(importPdfHubWriterProject(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow('invalid source SHA-256');
  });

  it('throws on invalid project data', async () => {
    const badZip = new Uint8Array([1, 2, 3, 4]);

    await expect(importPdfHubWriterProject(badZip)).rejects.toThrow();
  });

  it('exports and imports optional OCR project payload', async () => {
    const ocrResult = await mockOcrEngine.recognize({
      documentFingerprint: 'doc-project',
      profile: getOcrProfile('clean-scan'),
      pages: [
        {
          pageIndex: 0,
          imageBytes: new Uint8Array([1, 2, 3]),
          width: 595,
          height: 842,
        },
      ],
    });

    const ocrProject = createOcrProjectPayload({
      documentFingerprint: 'doc-project',
      result: ocrResult,
      regions: [
        createOcrRegion({
          id: 'region-1',
          documentFingerprint: 'doc-project',
          pageIndex: 0,
          mode: 'text',
          bbox: {
            x: 60,
            y: 620,
            width: 420,
            height: 180,
          },
          now: '2026-01-01T00:00:00.000Z',
        }),
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });

    const exported = await exportPdfHubWriterProject({
      originalPdfBytes: new Uint8Array([37, 80, 68, 70]),
      documentFingerprint: 'doc-project',
      elements: [],
      assets: [],
      ocrProject,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });

    expect(exported.ocrProjectIncluded).toBe(true);
    expect(exported.manifest.files.ocrManifest).toBe('ocr/manifest.json');
    expect(exported.manifest.counts.ocrPages).toBe(1);
    expect(exported.manifest.counts.ocrRegions).toBe(1);

    const imported = await importPdfHubWriterProject(exported.bytes);

    expect(imported.ocrProject).not.toBeNull();
    expect(imported.ocrProject?.manifest.documentFingerprint).toBe('doc-project');
    expect(imported.ocrProject?.result?.pages).toHaveLength(1);
    expect(imported.ocrProject?.regions).toHaveLength(1);
  });

  it('imports project without OCR payload as backward-compatible null OCR project', async () => {
    const exported = await exportPdfHubWriterProject({
      originalPdfBytes: new Uint8Array([37, 80, 68, 70]),
      documentFingerprint: 'doc-no-ocr',
      elements: [],
      assets: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });

    expect(exported.ocrProjectIncluded).toBe(false);
    expect(exported.manifest.files.ocrManifest).toBeUndefined();

    const imported = await importPdfHubWriterProject(exported.bytes);

    expect(imported.ocrProject).toBeNull();
  });
});
