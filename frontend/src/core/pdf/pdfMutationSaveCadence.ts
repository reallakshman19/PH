type NativePdfDocument = import('pdf-lib').PDFDocument;
type PdfLib = typeof import('pdf-lib');

const SMALL_DUPLICATE_BYTES = 512 * 1024;
const SMALL_DUPLICATE_OBJECT_COUNT = 160;
const SMALL_DUPLICATE_OBJECTS_PER_TURN = 128;
const SMALL_DUPLICATE_METADATA_TERMS = 4096;

/**
 * pdf-lib yields on a timer every 50 objects, even for a compact checkpoint.
 * Use wider turns only for a bounded, already parsed duplicate. This changes
 * scheduling, not the writer, compression, object identities, or recovery
 * behavior. When cost is not known, leave the writer's usual pacing intact.
 */
export function duplicateCheckpointObjectsPerTick(
  document: NativePdfDocument, lib: PdfLib, sourceBytes?: number,
): number | undefined {
  if (sourceBytes === undefined || !Number.isSafeInteger(sourceBytes) || sourceBytes <= 0 || sourceBytes > SMALL_DUPLICATE_BYTES) return;
  const objects = document.context.enumerateIndirectObjects();
  if (objects.length <= 50 || objects.length > SMALL_DUPLICATE_OBJECT_COUNT) return;

  let bytes = 0;
  let terms = SMALL_DUPLICATE_METADATA_TERMS;
  const pending = objects.map(([, object]) => object);
  // Bound both the investigation and the writer's turn. A few indirect
  // objects can still contain a large compressed direct array or dictionary.
  try {
    while (pending.length) {
      if (--terms < 0) return;
      const object = pending.pop()!;
      if (object instanceof lib.PDFStream) {
        // Generated streams can still have work left to flush/encode. Don't
        // force that work just to estimate the cost or widen their save turns.
        if (!(object instanceof lib.PDFRawStream)) return;
        bytes += object.contents.byteLength + 24;
        pending.push(object.dict);
      } else if (object instanceof lib.PDFDict) {
        const keys = object.keys();
        if (keys.length * 2 > terms - pending.length) return;
        bytes += 6 + keys.length * 2;
        for (const key of keys) {
          const value = object.get(key);
          if (!value) return;
          pending.push(key, value);
        }
      } else if (object instanceof lib.PDFArray) {
        if (object.size() > terms - pending.length) return;
        bytes += 2 + object.size();
        for (let index = 0; index < object.size(); index += 1) pending.push(object.get(index));
      } else if (object instanceof lib.PDFInvalidObject) {
        return;
      } else {
        // Indirect refs are leaves here; their objects are already inventoried.
        bytes += object.sizeInBytes();
      }
      if (!Number.isSafeInteger(bytes) || bytes > SMALL_DUPLICATE_BYTES) return;
    }
  } catch {
    return;
  }
  return SMALL_DUPLICATE_OBJECTS_PER_TURN;
}
