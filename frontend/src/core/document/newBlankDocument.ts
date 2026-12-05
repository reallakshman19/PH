import {v3BackupChanges,v3BackupState} from '@/core/engineering-v3/projectBackupState';
import { v4 as uuid } from 'uuid';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { pdfSaveWriteAccessMessage, requestPdfSaveWriteAccess } from '@/adapters/file/pdfSavePermission';
import { admitAndOpenPdfFile, firstAdmissionErrorMessage } from '@/core/admission/openPdf';
import { useAnnotationStore } from '@/core/annotations/store';
import { useCalloutStore } from '@/core/callout/store';
import { useCadModelingStore } from '@/core/cad-modeling/store';
import { usePipingTableStore } from '@/core/pipeline-geometry/table-store/pipingTableStore';
import { useEditorStore } from '@/core/editor/store';
import { useAcroFormStore } from '@/core/pdf-forms/store';
import { inspectPdfSignatureRisk } from '@/core/pdf-signatures/signatureRisk';
import { beginDocumentOpenIntent, isDocumentOpenIntentCurrent } from '@/core/session/documentOpenIntent';
import { activeCadSheet,useStandaloneCad,makeStandaloneCad,type StandaloneCadFile } from '@/core/engineering-canvas/standaloneDocument';
import { captureStandaloneV3File, currentStandaloneV3, standaloneV3FileName } from '@/core/engineering-v3/standaloneLive';
import { restoreStandaloneCadEdits,sameCadPathEdit,useCadProjectEdits } from '@/core/cad-modeling/cadProjectEditsStore';
import { countProjectZipChanges } from '@/core/cad-modeling/projectZipCoverage';
import { hasEngineeringProjectChanges, useEngineeringStore } from '@/core/engineering-workspace/store';
import { sameSchematicPage, useSchematicProject } from '@/core/schematic/schematicProjectStore';
import { getDocumentSessionGeneration,useSessionStore } from '@/core/session/store';
import { useToastStore } from '@/core/toast/store';
import { exportCurrentWriterProject } from '@/core/writer-v2/export/exportCurrentWriterProject';
import { safeDownloadBaseName } from '@/core/writer-v2/export/downloadWriterFile';
import { captureWriterPersistenceOwner, isWriterPersistenceOwnerCurrent } from '@/core/writer-v2/persistence/writerPersistenceOwner';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import type { BlankDocumentRequest } from './blankDocumentTypes';
import { performEditablePdfSave } from './fileSaveWorkflow';

export function captureBlankReplacement() {
  const cadSheet=activeCadSheet();
  const owner=captureWriterPersistenceOwner();
  return {
    owner,
    v3Backup:v3BackupState(owner.document.session.documentKey),
    annotations: useAnnotationStore.getState().annotations,
    callouts: useCalloutStore.getState().elements,
    formValues: useAcroFormStore.getState().values,
    pipingEdits: usePipingTableStore.getState().dirtyCells,
    cadSheet,
    standaloneV3: cadSheet?currentStandaloneV3(cadSheet):undefined,
    cad: useCadProjectEdits.getState(),
    schematic: useSchematicProject.getState(),
    engineering: useEngineeringStore.getState(),
  };
}

export type BlankReplacement = ReturnType<typeof captureBlankReplacement>;

function assertReplacementCurrent(replacement: BlankReplacement) {
  if (!isWriterPersistenceOwnerCurrent(replacement.owner)
    || useAnnotationStore.getState().annotations !== replacement.annotations
    || useCalloutStore.getState().elements !== replacement.callouts
    || useAcroFormStore.getState().values !== replacement.formValues
    || usePipingTableStore.getState().dirtyCells !== replacement.pipingEdits
    || activeCadSheet() !== replacement.cadSheet || useCadProjectEdits.getState().edits !== replacement.cad.edits
    || (replacement.cadSheet && currentStandaloneV3(replacement.cadSheet) !== replacement.standaloneV3)
    || useSchematicProject.getState().pages !== replacement.schematic.pages
    || useEngineeringStore.getState().current !== replacement.engineering.current
    || v3BackupState(replacement.owner.document.session.documentKey)!==replacement.v3Backup) {
    throw new Error('The current document or its edits changed. Review the workspace and try again.');
  }
}

export function getBlankReplacementConfirmation(replacement: BlankReplacement) {
  if(replacement.cadSheet)return window.isSecureContext&&window.showSaveFilePicker?{}:{saveUnavailable:'Download the CAD drawing before replacing it, or discard it explicitly.'};
  const { document, writer } = replacement.owner;
  const standalone = writer.documentMeta?.mode === 'blankDocument';
  const hasPipingEdits = Object.keys(replacement.pipingEdits).length > 0;
  const hasPdfWriterEdits = !standalone && writer.currentDocumentFingerprint === document.session.documentKey
    && writer.dirty && writer.elements.length > 0;
  const sessionDirty = document.session.isDirty || document.session.isDocumentDirty
    || document.session.isReviewDirty || document.session.isSessionDirty;
  const { cad, schematic } = replacement;
  const engineeringChanged = hasEngineeringProjectChanges(replacement.engineering, document.generation);
  const v3Changes=v3BackupChanges(replacement.v3Backup,document.session.activeRevisionId??document.session.documentKey);
  const hasCanvasChanges = v3Changes.total>0 || engineeringChanged || (cad.generation === document.generation &&
    countProjectZipChanges(cad.edits, cad.zipCoverage, edit => edit.pathId, sameCadPathEdit) > 0)
    || (schematic.generation === document.generation &&
      countProjectZipChanges(schematic.pages, schematic.zipCoverage, page => page.pageNumber, sameSchematicPage) > 0);
  if (hasCanvasChanges) {
    const source = document.session.workingBytes ?? document.session.originalBytes;
    const olderRevision = v3Changes.total>v3Changes.current || (engineeringChanged && replacement.engineering.bytes !== source)
      || (cad.generation === document.generation && cad.edits.length > 0 && cad.source !== source)
      || (schematic.generation === document.generation && schematic.pages.length > 0 && schematic.bytes !== source);
    return { saveUnavailable: olderRevision
      ? 'Some Canvas edits belong to an earlier PDF revision. Keep editing to review the Canvas project backup before replacing this PDF.'
      : 'Use Save Project to retain Canvas or schematic edits before replacing this PDF. PDF Save does not include these edits.' };
  }
  if (!sessionDirty && !standalone && !hasPipingEdits && !hasPdfWriterEdits) return null;
  if (hasPipingEdits) return { saveUnavailable: 'Export the edited piping tables from the current workspace before replacing it.' };
  if (hasPdfWriterEdits) return { saveUnavailable: 'Use Save Project in Writer to retain editable objects before replacing this PDF.' };
  if (!standalone && document.session.isEncryptedSource) {
    return { saveUnavailable: 'The current password-protected PDF cannot be rewritten. Export it from its workspace before replacing it.' };
  }
  if (!(standalone ? null : document.session.saveHandle) && !(window.isSecureContext && window.showSaveFilePicker)) {
    return { saveUnavailable: 'This browser cannot confirm a file save here. Keep editing to save or download a copy first.' };
  }
  return {};
}

export async function saveBeforeBlankReplacement(replacement: BlankReplacement): Promise<void> {
  assertReplacementCurrent(replacement);
  const confirmation = getBlankReplacementConfirmation(replacement);
  if (confirmation?.saveUnavailable) throw new Error(confirmation.saveUnavailable);
  if(replacement.cadSheet){
    const handle=await window.showSaveFilePicker!({suggestedName:standaloneV3FileName(replacement.cadSheet),types:[{description:'Canvas V3 drawing',accept:{'application/zip':['.zip']}}]});
    assertReplacementCurrent(replacement);
    const {bytes}=await captureStandaloneV3File(replacement.cadSheet);
    assertReplacementCurrent(replacement);
    await FileAdapter.writeHandle(handle,bytes);
    assertReplacementCurrent(replacement);
    return;
  }
  const { document, writer } = replacement.owner;
  if (writer.documentMeta?.mode === 'blankDocument') {
    const name = `${safeDownloadBaseName(writer.documentMeta.title)}.pdfhub.zip`;
    const handle = await FileAdapter.pickSaveTarget(name, 'writer-project');
    assertReplacementCurrent(replacement);
    const bytes = await exportCurrentWriterProject({ useWorker: false });
    assertReplacementCurrent(replacement);
    await FileAdapter.writeHandle(handle, bytes);
  } else {
    const { workingBytes, fileName, saveHandle } = document.session;
    if (!workingBytes || !fileName) throw new Error('There is no PDF ready to save.');
    // Acquire a target while the click still has transient browser activation.
    let newTarget: FileSystemFileHandle | undefined;
    if (saveHandle) {
      const access = await requestPdfSaveWriteAccess(saveHandle);
      assertReplacementCurrent(replacement);
      if (access !== 'ready') throw new Error(pdfSaveWriteAccessMessage(access));
    } else {
      newTarget = await FileAdapter.pickSaveTarget(fileName, 'pdf');
    }
    assertReplacementCurrent(replacement);
    if ((await inspectPdfSignatureRisk(workingBytes)).status !== 'UNSIGNED') {
      throw new Error('Use the current PDF’s Save action to review its signature warning before replacing it.');
    }
    assertReplacementCurrent(replacement);
    const saved = await performEditablePdfSave(document, useToastStore.getState().addToast, newTarget);
    if (!saved) throw new Error('The PDF save was not confirmed. The current document is still open.');
  }
  assertReplacementCurrent(replacement);
}

export async function createBlankDocument(request: BlankDocumentRequest, replacement: BlankReplacement): Promise<void> {
  assertReplacementCurrent(replacement);
  const intent = beginDocumentOpenIntent();
  const editor = useEditorStore.getState();
  const resetDrafting = () => {
    useCadModelingStore.getState().reset();
    usePipingTableStore.setState(usePipingTableStore.getInitialState());
    useCalloutStore.getState().clearElementsAfterCommit();
    useAnnotationStore.getState().setAnnotations([]);
    const canvas = request.mode === 'canvas' ? request : null;
    editor.setCadGridMode(canvas?.grid ? 'ortho' : 'none');
    editor.setCadGridSnap(Boolean(canvas?.grid && canvas.snap));
    editor.setCadGridSpacing(useEditorStore.getInitialState().cadGridSpacing);
    editor.setActiveTool('select');
    editor.setCadToolsOpen(request.mode === 'canvas');
  };

  if (request.mode === 'writer') {
    useWriterV2Store.getState().createBlankWriterDocument(request);
    useSessionStore.getState().clearDocument();
    resetDrafting();
    editor.setActiveMode('write');
    return;
  }

  if(request.mode==='canvas'&&!request.pdfBacked){
    const {title,width,height,calibration,grid,snap}=request;
    const file=makeStandaloneCad({id:uuid(),title,width,height,calibration,grid,snap},[]);
    openStandaloneCad(file,replacement,false);
    return;
  }
  const { PDFDocument, PDFName, PDFString } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  pdf.setTitle(request.title);
  // Identical sizes and titles must still produce separate session/draft keys.
  pdf.catalog.set(PDFName.of('PDFHubCreationId'), PDFString.of(uuid()));
  const count = request.mode==='pdf'?request.pageCount:1;
  for (let index = 0; index < count; index += 1) pdf.addPage([request.width, request.height]);
  const bytes = await pdf.save();
  assertReplacementCurrent(replacement);
  if (!isDocumentOpenIntentCurrent(intent)) throw new Error('A newer document action interrupted creation.');
  const stem = request.title.replace(/\.pdf$/i, '');
  const base = Array.from(stem, (character) =>
    character.charCodeAt(0) < 32 || /[\\/:*?"<>|]/.test(character) ? '-' : character,
  ).join('').trim() || 'Untitled';
  const file = new File([new Uint8Array(bytes)], `${base}.pdf`, { type: 'application/pdf' });
  const result = await admitAndOpenPdfFile(file, 'NEW_BLANK_DOCUMENT', {
    openIntent: intent,
    assertSourceCurrent: () => assertReplacementCurrent(replacement),
    preparePublication: () => () => {
      useWriterV2Store.getState().clearWriterV2();
      resetDrafting();
      editor.setActiveMode('view');
      if(request.mode==='canvas'){
        const cad=useCadModelingStore.getState();
        cad.setGridSpacing(useEditorStore.getState().cadGridSpacing);
        if(!request.grid)cad.toggleGridVisible();
        if(request.grid&&request.snap)cad.toggleGridSnap();
        useAnnotationStore.getState().setPageCalibration(1,request.calibration);
        useSessionStore.getState().setIsBlankCanvas(true);
      }
      useSessionStore.getState().setDirty(true);
    },
  });
  if (result.outcome !== 'ACCEPTED') {
    throw new Error(firstAdmissionErrorMessage(result) ?? 'Blank document creation was interrupted. Try again.');
  }
}

/** Validate before replacing the active document. No PDF bytes or revision are fabricated. */
export function openStandaloneCad(file:StandaloneCadFile,replacement:BlankReplacement,opened=true):void{
  assertReplacementCurrent(replacement);
  const validated=makeStandaloneCad(file.sheet,file.entities);
  beginDocumentOpenIntent();
  useWriterV2Store.getState().clearWriterV2();
  useSessionStore.getState().clearDocument();
  useCadModelingStore.getState().reset();
  usePipingTableStore.setState(usePipingTableStore.getInitialState());
  useCalloutStore.getState().clearElementsAfterCommit();
  useAnnotationStore.getState().setAnnotations([]);
  useStandaloneCad.setState({generation:getDocumentSessionGeneration(),sheet:validated.sheet});
  restoreStandaloneCadEdits(validated.entities,opened);
  const editor=useEditorStore.getState();
  editor.setActiveMode('view');editor.setActiveTool('select');
  editor.setCadToolsOpen(false);
}
