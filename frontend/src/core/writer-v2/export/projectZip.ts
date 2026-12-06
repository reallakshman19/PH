import {decodeArchive,encodeArchive,exportProjectZip,stripBulkSourceGeometry,type EngineeringProjectArchive} from '@/core/engineering-v3/projectArchive';
import { ENGINEERING_PROJECT_BYTE_LIMIT, parseEngineeringProject, type EngineeringData, type EngineeringProjectV1 } from '@/core/engineering-workspace/projectCodec';
import { parseSchematicProject, type SchematicPage, type SchematicProjectV1 } from '@/core/schematic/schematicProjectCodec';
import { parseCadProject, type CadPathEdit, type CadProject } from '@/core/cad-geometry/cadProjectCodec';
import { assertCanvasJoinReferences, parseNtsJoinProject, type NtsJoinProjectV1 } from '@/core/pipe-join/ntsJoinProject';
import type { NtsJoin } from '@/core/pipe-join/ntsJoin';
import JSZip from 'jszip';
import { JsonStructuralAdmissionError, scanJsonStructure } from '@/core/admission/zip/jsonStructuralAdmission';
import { WRITER_PROJECT_JSON_SOURCE_POLICY_V1 } from '@/core/admission/zip/writerProjectJsonSourcePolicy';
import type {
  WriterDocumentMetaV2,
  WriterDocumentMode,
  WriterElementV2,
} from '../types';
import type { WriterAssetRecordV2 } from '../persistence/indexedDbWriterStore';
import type { OcrProjectPayloadV1 } from '../../ocr/ocrProjectCodec';
import {
  readOcrProjectPayloadFromReader,
  writeOcrProjectPayloadToZip,
} from '../../ocr/ocrProjectCodec';
import {
  JSZipProjectArchiveReader,
  type ProjectArchiveReader,
} from '@/core/admission/zip/projectArchiveReader';

export interface PdfHubWriterProjectManifestV1 {
  schema: 'pdf-hub-project';
  schemaVersion: 1;
  createdAt: string;
  updatedAt: string;
  documentFingerprint: string;
  documentMode?: WriterDocumentMode;
  /** Sparse source-bound CAD state for standalone projects; never a PDF annotation. */
  cadProject?: CadProject;
  schematicProject?: SchematicProjectV1;
  ntsJoinProject?: NtsJoinProjectV1;
  source?: {
    kind: WriterDocumentMode;
    hasOriginalPdf: boolean;
    /** SHA-256 of the exact packaged original.pdf bytes, distinct from documentFingerprint. */
    originalPdfSha256?: string;
    /**
     * Where original.pdf lives. Absent means a ZIP member. 'host-pdf-prefix'
     * means the ZIP is embedded in an incrementally-updated editable PDF whose
     * first `byteLength` bytes are the original, so it is not stored twice.
     */
    originalPdfStorage?: WriterProjectOriginalPdfStorage;
  };
  files: {
    originalPdf?: 'original.pdf';
    writerElements: 'writer-elements.json';
    writerAssets: 'writer-assets.json';
    writerDocumentMeta?: 'writer-document-meta.json';
    assetDirectory: 'assets/';
    ocrManifest?: 'ocr/manifest.json';
    engineering?: 'engineering.json';
  };
  counts: {
    writerElements: number;
    writerAssets: number;
    ocrPages?: number;
    ocrCorrections?: number;
    ocrRegions?: number;
    ocrWriterInsertionCandidates?: number;
  };
}

export interface WriterProjectOriginalPdfStorage {
  kind: 'host-pdf-prefix';
  byteLength: number;
}

export const ORIGINAL_PDF_MEMBER = 'original.pdf';
const ENGINEERING_JSON_MEMBER = 'engineering.json';
const ENGINEERING_JSON_BYTE_LIMIT = Math.min(
  ENGINEERING_PROJECT_BYTE_LIMIT,
  WRITER_PROJECT_JSON_SOURCE_POLICY_V1.pathByteLimits[ENGINEERING_JSON_MEMBER],
);

function engineeringExportBudgetIssue(json: string): string | undefined {
  if (new TextEncoder().encode(json).byteLength > ENGINEERING_JSON_BYTE_LIMIT) {
    return 'the engineering member byte limit';
  }
  try {
    // Use the same non-parsing structural pass as standalone Writer import.
    // A compact, byte-small CAD archive can still contain too many JSON values.
    scanJsonStructure(json, ENGINEERING_JSON_MEMBER);
  } catch (error) {
    if (!(error instanceof JsonStructuralAdmissionError)) throw error;
    return `the engineering member's ${error.measured.metric} limit`;
  }
  return undefined;
}

export interface ExportPdfHubProjectInput {
  originalPdfBytes?: Uint8Array | null;
  /**
   * 'host-pdf-prefix': record the original's SHA-256 and length but omit the
   * original.pdf member; the importer restores it from the host PDF prefix.
   */
  originalPdfPlacement?: 'member' | 'host-pdf-prefix';
  documentFingerprint: string;
  documentMeta?: WriterDocumentMetaV2 | null;
  elements: WriterElementV2[];
  assets?: WriterAssetRecordV2[];
  ocrProject?: OcrProjectPayloadV1 | null;
  cadPathEdits?: readonly CadPathEdit[];
  schematicPages?: readonly SchematicPage[];
  engineering?: EngineeringData;
  engineeringV3?: EngineeringProjectArchive;
  ntsJoins?: readonly NtsJoin[];
  createdAt?: string;
  updatedAt?: string;
}

export interface V3RecoveryCompanionFile {
  fileName: string;
  bytes: Uint8Array;
  mimeType: string;
}

export interface ExportPdfHubProjectResult {
  bytes: Uint8Array;
  manifest: PdfHubWriterProjectManifestV1;
  elementCount: number;
  assetCount: number;
  ocrProjectIncluded: boolean;
  compatibilityWarnings?:readonly string[];
  v3RecoveryCompanion?: V3RecoveryCompanionFile;
}

export interface ImportPdfHubProjectResult {
  manifest: PdfHubWriterProjectManifestV1;
  /**
   * Backward-compatible field. Blank Writer projects intentionally have no
   * original PDF, so this is an empty Uint8Array and
   * manifest.source.hasOriginalPdf is false.
   */
  originalPdfBytes: Uint8Array;
  engineeringProject?: EngineeringProjectV1;
  engineeringV3?: EngineeringProjectArchive;
  documentMeta?: WriterDocumentMetaV2 | null;
  elements: WriterElementV2[];
  assets: WriterAssetRecordV2[];
  ocrProject: OcrProjectPayloadV1 | null;
  compatibilityWarnings?: readonly string[];
}

interface StoredAssetMetadata {
  id: string;
  documentFingerprint: string;
  kind: 'image';
  mimeType: string;
  fileName: string;
  width?: number;
  height?: number;
  createdAt: string;
  updatedAt: string;
}

export async function exportPdfHubWriterProject(
  input: ExportPdfHubProjectInput,
): Promise<ExportPdfHubProjectResult> {
  const now = new Date().toISOString();
  const createdAt = input.createdAt ?? input.documentMeta?.createdAt ?? now;
  const updatedAt = input.updatedAt ?? input.documentMeta?.updatedAt ?? now;
  const zip = new JSZip();
  const assets = input.assets ?? [];
  const documentMode = input.documentMeta?.mode ?? 'pdfOverlay';
  const hasOriginalPdf = Boolean(input.originalPdfBytes?.length);
  const originalPdfSha256 = hasOriginalPdf && input.originalPdfBytes
    ? await sourcePdfSha256(input.originalPdfBytes)
    : undefined;

  if (documentMode === 'pdfOverlay' && !hasOriginalPdf) {
    throw new Error('PDF overlay projects require originalPdfBytes.');
  }

  let cadProject: CadProject | undefined;
  if (input.cadPathEdits?.length) {
    if (documentMode !== 'pdfOverlay' || !originalPdfSha256 || input.originalPdfPlacement === 'host-pdf-prefix') {
      throw new Error('CAD edits require a standalone PDF-backed project.');
    }
    cadProject = parseCadProject(
      { version: input.cadPathEdits.some(edit => edit.native || edit.appearance) ? 3 : input.cadPathEdits.some(edit => edit.transform) ? 2 : 1, sourcePdfSha256: originalPdfSha256, edits: input.cadPathEdits },
      originalPdfSha256,
    );
  }

  let schematicProject: SchematicProjectV1 | undefined;
  if (input.schematicPages?.length) {
    if (documentMode !== 'pdfOverlay' || !originalPdfSha256 || input.originalPdfPlacement === 'host-pdf-prefix') {
      throw new Error('Schematic review requires a standalone PDF-backed project.');
    }
    schematicProject = parseSchematicProject(
      {version:1, sourcePdfSha256:originalPdfSha256, pages:input.schematicPages}, originalPdfSha256,
    );
  }

  let ntsJoinProject: NtsJoinProjectV1 | undefined;
  if (input.ntsJoins?.length) {
    if (documentMode !== 'pdfOverlay' || !originalPdfSha256 || input.originalPdfPlacement === 'host-pdf-prefix') {
      throw new Error('NTS joins require a standalone PDF-backed project.');
    }
    ntsJoinProject = parseNtsJoinProject({
      version: 1, sourcePdfSha256: originalPdfSha256, basis: 'pdf-sheet-only', joins: input.ntsJoins,
    }, originalPdfSha256);
  }

  const files: PdfHubWriterProjectManifestV1['files'] = {
    writerElements: 'writer-elements.json',
    writerAssets: 'writer-assets.json',
    assetDirectory: 'assets/',
  };

  const exportWarnings:string[]=[];
  let v3RecoveryCompanion: V3RecoveryCompanionFile | undefined;
  const hasEngineering=Boolean(input.engineering&&(input.engineering.objects.length||Object.keys(input.engineering.calibrations).length||input.engineering.regions?.length||input.engineering.recognitionGroups?.length));
  const hasV3=Boolean(input.engineeringV3?.regions.length&&documentMode==='pdfOverlay'&&originalPdfSha256&&input.originalPdfPlacement!=='host-pdf-prefix');
  if(hasEngineering||hasV3){
    if(documentMode!=='pdfOverlay'||!originalPdfSha256||input.originalPdfPlacement==='host-pdf-prefix')throw new Error('Canvas/MTO data requires a standalone PDF-backed project.');
    const engineering=parseEngineeringProject({version:1,sourcePdfSha256:originalPdfSha256,...(input.engineering??{objects:[],calibrations:{}})},originalPdfSha256);
    // Extend the existing engineering payload, not the shared ZIP member catalog.
    const legacyJson=JSON.stringify(engineering);
    let json=hasV3?JSON.stringify({...engineering,canvasV3:JSON.parse(encodeArchive(input.engineeringV3!))}):legacyJson;
    let budgetIssue=engineeringExportBudgetIssue(json);
    if(budgetIssue){
      if(hasV3){
        const companionBlob=await exportProjectZip(input.engineeringV3!);
        v3RecoveryCompanion={
          fileName:'canvas-v3-recovery.v3.zip',
          bytes:new Uint8Array(await companionBlob.arrayBuffer()),
          mimeType:'application/zip',
        };
        const slimV3=stripBulkSourceGeometry(input.engineeringV3!);
        const slimJson=JSON.stringify({...engineering,canvasV3:JSON.parse(encodeArchive(slimV3))});
        const slimIssue=engineeringExportBudgetIssue(slimJson);
        if(!slimIssue){
          json=slimJson;
          exportWarnings.push(`Canvas V3 raw source geometry exceeded ${budgetIssue}. The project keeps regions, routes and edits; the Canvas V3 recovery ZIP keeps the full model including raw source geometry.`);
          budgetIssue=undefined;
        }else{
          json=legacyJson;
          exportWarnings.push(`Canvas V3 exceeded ${slimIssue} even without raw source geometry. The project keeps the original PDF and region settings; use the Canvas V3 recovery ZIP for the full model and edits.`);
          budgetIssue=engineeringExportBudgetIssue(json);
        }
      }
      if(budgetIssue)throw new Error(`Canvas/MTO project exceeds ${budgetIssue}; the exported project could not be reopened.`);
    }
    files.engineering=ENGINEERING_JSON_MEMBER;zip.file(files.engineering,json);
  }
  if (ntsJoinProject) assertCanvasJoinReferences(ntsJoinProject,input.engineering);

  if (hasOriginalPdf) {
    files.originalPdf = 'original.pdf';
  }

  if (input.documentMeta) {
    files.writerDocumentMeta = 'writer-document-meta.json';
  }

  if (input.ocrProject) {
    files.ocrManifest = 'ocr/manifest.json';
  }

  const manifest: PdfHubWriterProjectManifestV1 = {
    schema: 'pdf-hub-project',
    schemaVersion: 1,
    createdAt,
    updatedAt,
    documentFingerprint: input.documentFingerprint,
    documentMode,
    ...(cadProject ? { cadProject } : {}),
    ...(schematicProject ? { schematicProject } : {}),
    ...(ntsJoinProject ? { ntsJoinProject } : {}),
    source: {
      kind: documentMode,
      hasOriginalPdf,
      ...(originalPdfSha256 ? { originalPdfSha256 } : {}),
      ...(hasOriginalPdf && input.originalPdfPlacement === 'host-pdf-prefix' && input.originalPdfBytes
        ? { originalPdfStorage: { kind: 'host-pdf-prefix', byteLength: input.originalPdfBytes.byteLength } as const }
        : {}),
    },
    files,
    counts: {
      writerElements: input.elements.length,
      writerAssets: assets.length,
      ocrPages: input.ocrProject?.manifest.counts.pages,
      ocrCorrections: input.ocrProject?.manifest.counts.corrections,
      ocrRegions: input.ocrProject?.manifest.counts.regions,
      ocrWriterInsertionCandidates:
        input.ocrProject?.manifest.counts.writerInsertionCandidates,
    },
  };

  if (input.ocrProject) {
    await writeOcrProjectPayloadToZip(zip, input.ocrProject);
  }

  zip.file('manifest.json', JSON.stringify(manifest, null, cadProject || schematicProject || ntsJoinProject ? 0 : 2));

  if (hasOriginalPdf && input.originalPdfBytes && input.originalPdfPlacement !== 'host-pdf-prefix') {
    zip.file(ORIGINAL_PDF_MEMBER, input.originalPdfBytes);
  }

  if (input.documentMeta) {
    zip.file(
      'writer-document-meta.json',
      JSON.stringify(
        {
          ...input.documentMeta,
          documentFingerprint: input.documentFingerprint,
          updatedAt,
        },
        null,
        2,
      ),
    );
  }

  zip.file(
    'writer-elements.json',
    JSON.stringify(
      input.elements.map((element) => ({
        ...element,
        documentFingerprint: input.documentFingerprint,
        assetIds: element.assetIds ? [...element.assetIds] : undefined,
        rect: { ...element.rect },
        style: { ...element.style },
      })),
      null,
      2,
    ),
  );

  const storedAssets: StoredAssetMetadata[] = [];

  for (const asset of assets) {
    const fileName = assetFileName(asset);
    const dataBytes = dataUrlToBytes(asset.dataUrl);

    zip.file(`assets/${fileName}`, dataBytes);

    storedAssets.push({
      id: asset.id,
      documentFingerprint: input.documentFingerprint,
      kind: asset.kind,
      mimeType: asset.mimeType,
      fileName,
      width: asset.width,
      height: asset.height,
      createdAt: asset.createdAt,
      updatedAt: asset.updatedAt,
    });
  }

  zip.file('writer-assets.json', JSON.stringify(storedAssets, null, 2));

  const bytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: {
      level: 6,
    },
  });

  return {
    bytes,
    manifest,
    elementCount: input.elements.length,
    assetCount: assets.length,
    ocrProjectIncluded: Boolean(input.ocrProject),
    ...(exportWarnings.length?{compatibilityWarnings:exportWarnings}:{}),
    ...(v3RecoveryCompanion?{v3RecoveryCompanion}:{}),
  };
}

export async function importPdfHubWriterProject(
  projectBytes: Uint8Array,
): Promise<ImportPdfHubProjectResult> {
  const zip = await JSZip.loadAsync(projectBytes);
  return importPdfHubWriterProjectFromReader(new JSZipProjectArchiveReader(zip));
}

export async function importPdfHubWriterProjectFromReader(
  reader: ProjectArchiveReader,
): Promise<ImportPdfHubProjectResult> {
  const manifest = await readJsonFile<PdfHubWriterProjectManifestV1>(
    reader,
    'manifest.json',
  );

  validateManifest(manifest);

  const originalPdfBytes = manifest.files.originalPdf
    ? await readBinaryFile(reader, manifest.files.originalPdf)
    : new Uint8Array();
  if (manifest.source?.originalPdfSha256) {
    const actualSourceSha256 = await sourcePdfSha256(originalPdfBytes);
    if (actualSourceSha256 !== manifest.source.originalPdfSha256) {
      throw new Error('Writer project original PDF source SHA-256 mismatch.');
    }
  }

  if (manifest.cadProject !== undefined) {
    if (!originalPdfBytes.byteLength || manifest.source?.originalPdfStorage || manifest.documentMode === 'blankDocument') {
      throw new Error('CAD edits require a standalone PDF-backed project.');
    }
    manifest.cadProject = parseCadProject(manifest.cadProject, manifest.source?.originalPdfSha256);
  }

  if (manifest.schematicProject !== undefined) {
    if (!originalPdfBytes.byteLength || manifest.source?.originalPdfStorage || manifest.documentMode === 'blankDocument') {
      throw new Error('Schematic review requires a standalone PDF-backed project.');
    }
    manifest.schematicProject = parseSchematicProject(manifest.schematicProject, manifest.source?.originalPdfSha256);
  }

  if (manifest.ntsJoinProject !== undefined) {
    if (!originalPdfBytes.byteLength || manifest.source?.originalPdfStorage || manifest.documentMode === 'blankDocument') {
      throw new Error('NTS joins require a standalone PDF-backed project.');
    }
    manifest.ntsJoinProject = parseNtsJoinProject(manifest.ntsJoinProject, manifest.source?.originalPdfSha256);
  }

  const documentMeta = manifest.files.writerDocumentMeta
    ? await readJsonFile<WriterDocumentMetaV2>(
        reader,
        manifest.files.writerDocumentMeta,
      )
    : null;

  let engineeringProject: EngineeringProjectV1 | undefined;
  let v3Raw:unknown;
  if (manifest.files.engineering !== undefined) {
    if (manifest.files.engineering !== 'engineering.json' || !originalPdfBytes.byteLength
      || manifest.source?.originalPdfStorage || manifest.documentMode === 'blankDocument') {
      throw new Error('Invalid Canvas/MTO project member.');
    }
    const json = await reader.readText(manifest.files.engineering);
    if (new TextEncoder().encode(json).byteLength > ENGINEERING_PROJECT_BYTE_LIMIT) throw new Error('Canvas/MTO project exceeds its 16 MiB geometry budget.');
    const raw=JSON.parse(json);engineeringProject=parseEngineeringProject(raw,manifest.source?.originalPdfSha256);v3Raw=raw.canvasV3;
  } else if (reader.has('engineering.json')) {
    throw new Error('Canvas/MTO member is not referenced by the project.');
  }

  if (manifest.ntsJoinProject) assertCanvasJoinReferences(manifest.ntsJoinProject,engineeringProject);

  const elements = await readJsonFile<WriterElementV2[]>(
    reader,
    manifest.files.writerElements,
  );

  const storedAssets = await readJsonFile<StoredAssetMetadata[]>(
    reader,
    manifest.files.writerAssets,
  );

  const assets: WriterAssetRecordV2[] = [];

  for (const asset of storedAssets) {
    const bytes = await readBinaryFile(
      reader,
      `${manifest.files.assetDirectory}${asset.fileName}`,
    );

    assets.push({
      id: asset.id,
      documentFingerprint: manifest.documentFingerprint,
      kind: asset.kind,
      mimeType: asset.mimeType,
      dataUrl: bytesToDataUrl(bytes, asset.mimeType),
      width: asset.width,
      height: asset.height,
      createdAt: asset.createdAt,
      updatedAt: asset.updatedAt,
    });
  }

  const ocrProject = await readOcrProjectPayloadFromReader(reader);
  const compatibilityWarnings: string[] = [];
  let engineeringV3:EngineeringProjectArchive|undefined;
  if(v3Raw!==undefined&&originalPdfBytes.byteLength){
    try{
      const decoded=decodeArchive(JSON.stringify(v3Raw));
      if(decoded.archive.documentId===manifest.documentFingerprint)engineeringV3=decoded.archive;
      else compatibilityWarnings.push('Engineering V3 data belongs to another source; existing project content was opened.');
      compatibilityWarnings.push(...decoded.notes);
    }catch(e){compatibilityWarnings.push('Engineering V3: '+String(e));}
  }
  if (manifest.files.originalPdf && !manifest.source?.originalPdfSha256) {
    compatibilityWarnings.push('Legacy Writer project source PDF has no SHA-256 integrity record (unverified source bytes).');
  }
  if (documentMeta && documentMeta.documentFingerprint !== manifest.documentFingerprint) {
    compatibilityWarnings.push('Writer document metadata fingerprint was normalized to the manifest fingerprint.');
  }
  for (const element of elements) {
    if (element.documentFingerprint !== manifest.documentFingerprint) {
      compatibilityWarnings.push(`Writer element ${element.id || '(unnamed)'} fingerprint was normalized to the manifest fingerprint.`);
    }
  }
  for (const asset of storedAssets) {
    if (asset.documentFingerprint !== manifest.documentFingerprint) {
      compatibilityWarnings.push(`Writer asset ${asset.id || '(unnamed)'} fingerprint was normalized to the manifest fingerprint.`);
    }
  }

  return {
    manifest,
    originalPdfBytes,
    engineeringProject,
    engineeringV3,
    documentMeta: documentMeta
      ? {
          ...documentMeta,
          documentFingerprint: manifest.documentFingerprint,
        }
      : null,
    elements: elements.map((element) => ({
      ...element,
      documentFingerprint: manifest.documentFingerprint,
      assetIds: element.assetIds ? [...element.assetIds] : undefined,
      rect: { ...element.rect },
      style: { ...element.style },
    })),
    assets,
    ocrProject,
    compatibilityWarnings: Object.freeze([...compatibilityWarnings]),
  };
}

export async function sourcePdfSha256(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Writer project source SHA-256 validation is unavailable.');
  }
  // Copy only the exact view so shared-buffer offsets cannot change the digest.
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return `sha256:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function validateManifest(manifest: PdfHubWriterProjectManifestV1): void {
  if (manifest.schema !== 'pdf-hub-project') {
    throw new Error(`Unsupported project schema: ${manifest.schema}`);
  }

  if (manifest.schemaVersion !== 1) {
    throw new Error(
      `Unsupported project schemaVersion: ${manifest.schemaVersion}`,
    );
  }

  if (!manifest.documentFingerprint) {
    throw new Error('Project manifest is missing documentFingerprint.');
  }
  if (manifest.source?.originalPdfSha256 !== undefined) {
    if (typeof manifest.source.originalPdfSha256 !== 'string'
      || !/^sha256:[a-f0-9]{64}$/.test(manifest.source.originalPdfSha256)
      || !manifest.files.originalPdf) {
      throw new Error('Writer project manifest contains invalid source SHA-256 metadata.');
    }
  }

  const isBlankDocument =
    manifest.documentMode === 'blankDocument' ||
    manifest.source?.kind === 'blankDocument';

  if (!isBlankDocument && !manifest.files.originalPdf) {
    throw new Error('PDF overlay project manifest is missing originalPdf.');
  }
}

async function readJsonFile<T>(reader: ProjectArchiveReader, path: string): Promise<T> {
  if (!reader.has(path)) {
    throw new Error(`Project ZIP missing required file: ${path}`);
  }

  return JSON.parse(await reader.readText(path)) as T;
}

async function readBinaryFile(
  reader: ProjectArchiveReader,
  path: string,
): Promise<Uint8Array> {
  if (!reader.has(path)) {
    throw new Error(`Project ZIP missing required file: ${path}`);
  }

  return reader.readBytes(path);
}

function assetFileName(asset: WriterAssetRecordV2): string {
  const ext = mimeExtension(asset.mimeType);
  return `${safeFilePart(asset.id)}.${ext}`;
}

function safeFilePart(value: string): string {
  return value
    .trim()
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/-+/g, '-')
    .slice(0, 160);
}

function mimeExtension(mimeType: string): string {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') return 'jpg';
  if (mimeType === 'image/webp') return 'webp';
  return 'bin';
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const [, base64] = dataUrl.split(',');

  if (!base64) {
    throw new Error('Invalid asset data URL.');
  }

  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return ['data', `${mimeType};base64,${globalThis.btoa(binary)}`].join(':');
}
