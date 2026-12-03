import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { expect, it } from 'vitest';
import { exportPdfHubWriterProject, importPdfHubWriterProject } from '@/core/writer-v2/export/projectZip';
import type { NtsJoin } from './ntsJoin';

it('round-trips only a review join and the untouched original PDF in a standalone project', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  const originalPdfBytes = await doc.save();
  const joins: NtsJoin[] = [{ pageNumber: 1,
    a: { annotationId: 'a', vertex: 1, x: 100, y: 100 },
    b: { annotationId: 'b', vertex: 0, x: 115, y: 100 } }];
  const input = { originalPdfBytes, elements: [], documentFingerprint: 'nts-fixture' };
  const saved = await exportPdfHubWriterProject({ ...input, ntsJoins: joins });
  const reopened = await importPdfHubWriterProject(saved.bytes);
  expect(reopened.originalPdfBytes).toEqual(originalPdfBytes);
  expect(reopened.manifest.ntsJoinProject?.basis).toBe('pdf-sheet-only');
  expect(reopened.manifest.ntsJoinProject?.joins).toEqual(joins);
  expect((await exportPdfHubWriterProject(input)).manifest.ntsJoinProject).toBeUndefined();
  await expect(exportPdfHubWriterProject({ ...input, originalPdfPlacement: 'host-pdf-prefix', ntsJoins: joins }))
    .rejects.toThrow('standalone');
  const archive = await JSZip.loadAsync(saved.bytes);
  const manifest = { ...saved.manifest, ntsJoinProject: { ...saved.manifest.ntsJoinProject, sourcePdfSha256: 'sha256:' + 'f'.repeat(64) } };
  archive.file('manifest.json', JSON.stringify(manifest));
  await expect(importPdfHubWriterProject(await archive.generateAsync({ type: 'uint8array' }))).rejects.toThrow('different PDF');
});

it('qualifies Canvas-anchored review data only with the exact matching objects in the ZIP', async()=>{
  const doc=await PDFDocument.create();
  doc.addPage([500,400]);
  const originalPdfBytes=await doc.save();
  const objects=[{id:'eng-a',points:[0,100,100,100]},{id:'eng-b',points:[115,100,215,100]}].map(({id,points})=>({
    id,type:'perimeter-takeoff' as const,origin:'vector' as const,pageNumber:1,createdAt:1,updatedAt:1,
    rect:{x:points[0],y:100,width:100,height:1},data:{points,coordinateSpace:'page' as const,branchName:'A',boreMm:80},
  }));
  const input={originalPdfBytes,documentFingerprint:'nts-eng',elements:[]};
  const joins:NtsJoin[]=[{pageNumber:1,geometryBasis:'canvas-mto',
    a:{annotationId:'eng-a',vertex:1,x:100,y:100},b:{annotationId:'eng-b',vertex:0,x:115,y:100}}];
  await expect(exportPdfHubWriterProject({...input,ntsJoins:joins})).rejects.toThrow('missing Canvas');
  const saved=await exportPdfHubWriterProject({...input,ntsJoins:joins,engineering:{objects,calibrations:{}}});
  const reopened=await importPdfHubWriterProject(saved.bytes);
  expect(reopened.manifest.ntsJoinProject?.joins).toEqual(joins);
  expect(reopened.engineeringProject?.objects).toEqual(objects);
  const zip=await JSZip.loadAsync(saved.bytes);
  const body=JSON.parse(await zip.file('engineering.json')!.async('text'));
  body.objects[0].data.points[2]=99.999;
  zip.file('engineering.json',JSON.stringify(body));
  await expect(importPdfHubWriterProject(await zip.generateAsync({type:'uint8array'}))).rejects.toThrow('do not match');
});
