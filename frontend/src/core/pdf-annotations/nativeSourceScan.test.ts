import { describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { bindNativeSourceScan, nativeSourceForWrite } from './nativeSourceScan';
import * as reader from './nativeAnnotationReader';
import { writeNativePdfAnnotations } from './nativeAnnotationWriter';

async function sourceFixture() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 400]);
  const dict = doc.context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30],
    Contents: doc.context.obj('Example'), NM: doc.context.obj('note-1'),
  });
  page.node.set(doc.context.obj('Annots'), doc.context.obj([doc.context.register(dict)]));
  const bytes = await doc.save();
  const authorization = { sourceRevision: await FileAdapter.hashBytes(bytes), sourcePageIds: ['p1'], tombstones: [] };
  const scan = await reader.readNativePdfAnnotations(bytes);
  await bindNativeSourceScan(authorization, bytes, scan);
  return { bytes, authorization, scan };
}

describe('operation-bound native source scan', () => {
  it('uses an exact copied PDF, retains the same native model and raw coverage, and isolates returned data', async () => {
    const { bytes, authorization, scan } = await sourceFixture();
    expect(scan.annotations).toHaveLength(1);
    expect(scan.sourceRoots).toHaveLength(1);
    const copied = new Uint8Array(bytes);
    const pending = nativeSourceForWrite(copied, authorization);
    copied[0] ^= 1;
    const first = await pending;
    expect(first.bytes[0]).toEqual(bytes[0]);
    expect(first.scan).toEqual(scan);
    first.scan?.annotations.splice(0);
    first.scan?.sourceRoots?.splice(0);
    expect((await nativeSourceForWrite(bytes, authorization)).scan).toEqual(scan);
  });

  it('does not reuse changed bytes, a copied authorization object, or a different revision', async () => {
    const { bytes, authorization, scan } = await sourceFixture();
    const changed = new Uint8Array(bytes);
    changed[0] ^= 1;
    expect((await nativeSourceForWrite(changed, authorization)).scan).toBeUndefined();
    expect((await nativeSourceForWrite(bytes, { ...authorization })).scan).toBeUndefined();
    const other = { ...authorization, sourceRevision: 'different-revision' };
    await bindNativeSourceScan(other, bytes, scan);
    expect((await nativeSourceForWrite(bytes, other)).scan).toBeUndefined();
    authorization.sourceRevision = 'different-revision';
    expect((await nativeSourceForWrite(bytes, authorization)).scan).toBeUndefined();
  });

  it('avoids the duplicate read only for exact bytes and preserves output native annotation identity', async () => {
    const { bytes, authorization, scan } = await sourceFixture();
    const read = vi.spyOn(reader, 'readNativePdfAnnotations');
    try {
      const original = await writeNativePdfAnnotations(bytes, scan.annotations, { replaceManagedAnnotations: true });
      expect(read).toHaveBeenCalledTimes(1);
      const fast = await writeNativePdfAnnotations(bytes, scan.annotations, { replaceManagedAnnotations: true, nativeDeletionAuthorization: authorization });
      expect(read).toHaveBeenCalledTimes(1);
      expect(await reader.readNativePdfAnnotations(fast.bytes)).toEqual(await reader.readNativePdfAnnotations(original.bytes));

      // Simulates a caller that serialized content before native annotation writing.
      const altered = await PDFDocument.load(bytes);
      altered.setTitle('Different source bytes');
      await writeNativePdfAnnotations(await altered.save(), scan.annotations, {
        replaceManagedAnnotations: true, nativeDeletionAuthorization: authorization, sourceBytesForAuthorization: bytes,
      });
      expect(read).toHaveBeenCalledTimes(4);
    } finally { read.mockRestore(); }
  });
});
