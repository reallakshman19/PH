import { expect, it } from 'vitest';
import { parseSchematicProject, schematicInRegion, type SchematicPage } from './schematicProjectCodec';
import { schematicGroups } from './connectivity';
import JSZip from 'jszip';
import { exportPdfHubWriterProject, importPdfHubWriterProject } from '@/core/writer-v2/export/projectZip';

const sha = 'sha256:' + 'a'.repeat(64);
const sample: SchematicPage = {
  pageNumber:1, pageWidth:100, pageHeight:100,
  graph: {
    nodes: [
      { id:'a',kind:'off-page',label:'Source A',point:{x:10,y:20} },
      { id:'b',kind:'equipment',label:'Panel',point:{x:80,y:40} },
      { id:'c',kind:'off-page',label:'Source C',point:{x:10,y:60} },
    ],
    links: [
      { id:'link-a',kind:'signal',from:'a',to:'b',waypoints:[{x:45,y:20}] },
      { id:'link-c',kind:'signal',from:'c',to:'b',waypoints:[{x:45,y:80}] },
    ],
  },
};
const payload = (pages: unknown) => ({version:1,sourcePdfSha256:sha,pages});

it('restores logical relationships, without joining a common equipment symbol', () => {
  const decoded = parseSchematicProject(payload([sample]),sha);
  expect(decoded.pages).toEqual([sample]);
  expect(schematicGroups(decoded.pages[0].graph,'signal')).toHaveLength(2);
});

it('rejects duplicate pages, unsupported endpoints, off-page geometry and digest changes', () => {
  expect(() => parseSchematicProject(payload([sample,sample]),sha)).toThrow('Invalid');
  expect(() => parseSchematicProject(payload([sample]),'sha256:' + 'b'.repeat(64))).toThrow('different source PDF');
  const [ln] = sample.graph.links;
  const withLink = (overrides:{to?:string;waypoints?:{x:number;y:number}[]}) => [{...sample,graph:{...sample.graph,links:[{...ln,...overrides}]}}];
  expect(() => parseSchematicProject(payload(withLink({to:'x'})),sha)).toThrow('confirmed symbols');
  expect(() => parseSchematicProject(payload(withLink({waypoints:[{x:101,y:10}]})),sha)).toThrow('Invalid');
});

it('does not fabricate a cropped link when a waypoint crosses the region boundary', () => {
  const view = schematicInRegion(sample.graph,{x:0,y:0,width:100,height:65});
  expect(view.nodes).toHaveLength(3);
  expect(view.links.map(link => link.id)).toEqual(['link-a']);
  expect(sample.graph.links).toHaveLength(2);
});

it('coexists with CAD deltas and preserves exact PDF source bytes in the ZIP', async () => {
  const originalPdfBytes = Uint8Array.of(37,80,68,70,45,1,2,3);
  const result = await exportPdfHubWriterProject({
    documentFingerprint:'same', originalPdfBytes, elements:[], schematicPages:[sample],
    cadPathEdits:[{pageNumber:1,pathId:'cad-op-path-1-1',pathSha256:sha,x:4,y:0,hidden:false}],
  });
  const parsed = await importPdfHubWriterProject(result.bytes);
  expect(parsed.originalPdfBytes).toEqual(originalPdfBytes);
  expect(parsed.manifest.schematicProject?.pages).toEqual([sample]);
  expect(parsed.manifest.cadProject?.edits).toHaveLength(1);
  const zip = await JSZip.loadAsync(result.bytes);
  const manifest = { ...result.manifest, schematicProject:payload([sample]) };
  zip.file('manifest.json',JSON.stringify(manifest));
  await expect(importPdfHubWriterProject(await zip.generateAsync({type:'uint8array'}))).rejects.toThrow('different source PDF');
});

it('withholds a prior-revision graph without blocking capture of the current PDF', async () => {
  const {captureSchematicPages, restoreSchematicProject, schematicNeedsOriginalRevision, useSchematicProject} =
    await import('./schematicProjectStore');
  const {useSessionStore} = await import('@/core/session/store');
  const original = useSessionStore.getState().workingBytes;
  const saved = useSchematicProject.getState();
  const first = Uint8Array.of(1,2,3), changed = Uint8Array.of(4,5,6);
  try {
    useSessionStore.setState({workingBytes:first});
    restoreSchematicProject({version:1,sourcePdfSha256:sha,pages:[sample]});
    expect(captureSchematicPages(first)).toEqual([sample]);
    useSessionStore.setState({workingBytes:changed});
    expect(captureSchematicPages(changed)).toBeUndefined();
    expect(schematicNeedsOriginalRevision(changed)).toBe(true);
    expect(useSchematicProject.getState().pages).toEqual([sample]);
  } finally {
    useSessionStore.setState({workingBytes:original});
    useSchematicProject.setState(saved,true);
  }
});
