import {useToastStore} from '@/core/toast/store';
import type { EngineeringData } from '@/core/engineering-workspace/projectCodec';
import type { NtsJoin } from '@/core/pipe-join/ntsJoin';
import type { SchematicPage } from '@/core/schematic/schematicProjectCodec';
import type { CadPathEdit } from '@/core/cad-geometry/cadProjectCodec';
import { useWriterV2Store } from '../writerV2Store';
import { validateOcrProjectPayload, type OcrProjectPayloadV1 } from '@/core/ocr/ocrProjectCodec';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { createOcrProjectPayloadFromStore } from '@/core/ocr/ocrHydrationBridge';
import {
  exportPdfHubWriterProject,
  type ExportPdfHubProjectInput,
  type ExportPdfHubProjectResult,
  type V3RecoveryCompanionFile,
} from './projectZip';
import {
  createDefaultExportWorkerClient,
  type ExportWorkerClient,
} from '@/core/export/exportWorkerClient';

export interface ExportCurrentWriterProjectInput {
  originalPdfBytes?: Uint8Array | null;
  documentFingerprint?: string;
  /** Revision of the exact PDF bytes supplied for this project. */
  sourceRevisionId?: string;
  /** Optional same-document OCR snapshot captured by the Save Project caller. */
  ocrProject?: OcrProjectPayloadV1 | null;
  cadPathEdits?: readonly CadPathEdit[];
  schematicPages?: readonly SchematicPage[];
  engineering?: EngineeringData;
  ntsJoins?: readonly NtsJoin[];
  /**
   * Force main-thread (false) or worker (true) execution. Defaults to
   * `typeof Worker !== 'undefined'` — see exportCurrentWriterPdf.ts for the
   * same pattern and rationale.
   */
  useWorker?: boolean;
  workerClient?: Pick<ExportWorkerClient, 'packProjectZip'>;
  onRecoveryCompanion?: (companion: V3RecoveryCompanionFile) => void;
  onCanvasV3Packed?: (archive: NonNullable<ExportPdfHubProjectInput['engineeringV3']>) => void;
}

export async function exportCurrentWriterProject(
  input: ExportCurrentWriterProjectInput = {},
): Promise<Uint8Array> {
  const state = useWriterV2Store.getState();
  const documentFingerprint =
    input.documentFingerprint
    ?? state.currentDocumentFingerprint
    ?? state.documentMeta?.documentFingerprint;

  if (!documentFingerprint) {
    throw new Error('Cannot export DocPlane project without documentFingerprint.');
  }

  if (state.documentMeta?.mode !== 'blankDocument' && !input.originalPdfBytes) {
    throw new Error('Cannot export PDF overlay project without originalPdfBytes.');
  }

  let resolvedOcrProject: OcrProjectPayloadV1 | null = null;
  if (input.ocrProject !== undefined) {
    if (input.ocrProject) {
      if (input.ocrProject.manifest.documentFingerprint !== documentFingerprint) {
        throw new Error('Cannot export OCR state belonging to a different document.');
      }
      if (!validateOcrProjectPayload(input.ocrProject).valid) {
        throw new Error('Cannot export invalid OCR project data.');
      }
    }
    resolvedOcrProject = input.ocrProject;
  } else {
    const ocr = useOcrStore.getState();
    const includesOcr =
      ocr.documentFingerprint === documentFingerprint
      && Boolean(
        ocr.result || ocr.regions.length > 0 || ocr.corrections.length > 0,
      );
    if (includesOcr) {
      resolvedOcrProject = createOcrProjectPayloadFromStore({
        store: ocr,
        documentFingerprint,
      });
    }
  }

  // Optional Canvas V3 snapshot. Surface any capture failure cleanly (C00.11a / IR-212).
  let engineeringV3: ExportPdfHubProjectInput['engineeringV3'];
  const captureWarnings: string[] = [];
  if (input.originalPdfBytes?.length) {
    try {
      const m = await import('@/core/engineering-v3/sharedProject');
      engineeringV3 = await m.captureEngineeringProject(documentFingerprint, input.sourceRevisionId);
      if (!engineeringV3 && m.engineeringSessions(documentFingerprint).size) {
        captureWarnings.push('Canvas V3 edits from another PDF revision were kept locally but not included in this project.');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      captureWarnings.push(`Canvas V3 capture failed: ${message}`);
      useToastStore.getState().addToast({
        type: 'error',
        title: 'Canvas V3 capture warning',
        message: `Could not capture Canvas V3 edits: ${message}`,
        duration: 10000,
      });
    }
  }
  const packInput: ExportPdfHubProjectInput = {
    originalPdfBytes: input.originalPdfBytes,
    documentFingerprint,
    documentMeta: state.documentMeta,
    elements: state.elements,
    assets: state.assetRecords,
    ocrProject: resolvedOcrProject,
    ...(input.cadPathEdits?.length ? { cadPathEdits: input.cadPathEdits } : {}),
    ...(input.schematicPages?.length ? { schematicPages: input.schematicPages } : {}),
    ...(input.engineering ? { engineering: input.engineering } : {}),
    ...(engineeringV3 ? { engineeringV3 } : {}),
    ...(input.ntsJoins?.length ? { ntsJoins: input.ntsJoins } : {}),
  };

  const shouldUseWorker = input.useWorker ?? typeof Worker !== 'undefined';

  const result = shouldUseWorker
    ? await runPackProjectZipViaWorker(packInput, input.workerClient)
    : await exportPdfHubWriterProject(packInput);

  if (result.v3RecoveryCompanion) {
    input.onRecoveryCompanion?.(result.v3RecoveryCompanion);
  }

  for (const message of [...captureWarnings, ...(result.compatibilityWarnings ?? [])]) {
    useToastStore.getState().addToast({type:'info',title:'Project saved with a Canvas V3 note',message,duration:9000});
  }
  if(engineeringV3&&(!result.v3RecoveryCompanion||input.onRecoveryCompanion)) input.onCanvasV3Packed?.(engineeringV3);
  return result.bytes;
}

async function runPackProjectZipViaWorker(
  payload: ExportPdfHubProjectInput,
  injectedClient: Pick<ExportWorkerClient, 'packProjectZip'> | undefined,
): Promise<ExportPdfHubProjectResult> {
  if (injectedClient) {
    return injectedClient.packProjectZip(payload);
  }

  const client = createDefaultExportWorkerClient();
  try {
    return await client.packProjectZip(payload);
  } finally {
    client.dispose();
  }
}
