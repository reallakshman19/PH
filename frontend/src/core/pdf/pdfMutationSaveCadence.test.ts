import { expect, it } from 'vitest';
import * as lib from 'pdf-lib';
import { duplicateCheckpointObjectsPerTick } from './pdfMutationSaveCadence';

async function compactGraph() {
  const doc = await lib.PDFDocument.create();
  doc.addPage([300, 400]).drawText('ARTWORK');
  for (let i = 0; i < 66; i += 1) doc.context.register(doc.context.obj({ Ordinal: i }));
  return new Uint8Array(await doc.save());
}

it('changes only pacing, and emits identical PDF bytes from the same compact graph', async () => {
  const bytes = await compactGraph();
  const slower = await lib.PDFDocument.load(bytes, { updateMetadata: false });
  const quicker = await lib.PDFDocument.load(bytes, { updateMetadata: false });
  const objectsPerTick = duplicateCheckpointObjectsPerTick(quicker, lib, bytes.byteLength);
  expect(objectsPerTick).toBe(128);
  const usualBytes = await slower.save();
  const quickerBytes = await quicker.save({ objectsPerTick });
  expect(quickerBytes).toEqual(usualBytes);
  expect((await lib.PDFDocument.load(quickerBytes)).getPage(0).getSize()).toEqual({ width: 300, height: 400 });
});

it('keeps ordinary pacing for unknown, heavy, or not-yet-serialized graphs', async () => {
  const bytes = await compactGraph();
  const read = () => lib.PDFDocument.load(bytes, { updateMetadata: false });
  const compact = await read();
  expect(duplicateCheckpointObjectsPerTick(compact, lib)).toBeUndefined();
  expect(duplicateCheckpointObjectsPerTick(compact, lib, 1024 * 1024)).toBeUndefined();
  const largeStream = await read();
  largeStream.context.register(largeStream.context.stream(new Uint8Array(768 * 1024)));
  expect(duplicateCheckpointObjectsPerTick(largeStream, lib, bytes.byteLength)).toBeUndefined();
  const largeGraph = await read();
  for (let i = 0; i < 160; i += 1) largeGraph.context.register(lib.PDFNumber.of(i));
  expect(duplicateCheckpointObjectsPerTick(largeGraph, lib, bytes.byteLength)).toBeUndefined();
  const complexDirectGraph = await read();
  complexDirectGraph.context.register(complexDirectGraph.context.obj(new Array<number>(5000).fill(1)));
  expect(duplicateCheckpointObjectsPerTick(complexDirectGraph, lib, bytes.byteLength)).toBeUndefined();
  const pendingStream = await read();
  pendingStream.getPage(0).drawText('NEW CONTENT');
  expect(duplicateCheckpointObjectsPerTick(pendingStream, lib, bytes.byteLength)).toBeUndefined();
});
