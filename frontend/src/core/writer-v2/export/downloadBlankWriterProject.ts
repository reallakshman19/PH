import { autosaveCurrentWriterDraft } from '../persistence/writerAutosave';
import { captureWriterPersistenceOwner, isWriterPersistenceOwnerCurrent } from '../persistence/writerPersistenceOwner';
import { downloadWriterBytes, safeDownloadBaseName } from './downloadWriterFile';
import { exportCurrentWriterProject } from './exportCurrentWriterProject';

/** The editable Writer project, not a flattened PDF or a native PDF rewrite. */
export async function downloadBlankWriterProject(): Promise<string> {
  const owner = captureWriterPersistenceOwner();
  const meta = owner.writer.documentMeta;
  if (meta?.mode !== 'blankDocument') throw new Error('No blank Writer document is active.');

  const check = () => {
    if (!isWriterPersistenceOwnerCurrent(owner)) {
      throw new Error('The Writer document changed before the project could be downloaded. Try saving again.');
    }
  };
  await autosaveCurrentWriterDraft(undefined, { force: true });
  check();
  const bytes = await exportCurrentWriterProject({
    documentFingerprint: meta.documentFingerprint,
    useWorker: false,
  });
  check();

  const name = `${safeDownloadBaseName(meta.title)}.pdfhub.zip`;
  downloadWriterBytes(bytes, name, 'application/zip');
  return name;
}
