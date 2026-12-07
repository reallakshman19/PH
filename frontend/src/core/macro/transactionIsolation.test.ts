import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { useAnnotationStore } from '@/core/annotations/store';
import { useCalloutStore } from '@/core/callout/store';
import { beginMacroTransaction, rollbackMacroTransaction } from './transaction';
import { executeMacroRecipe } from './executor';
import type { MacroMutableState } from './registry';

describe('detached workflow transactions', () => {
  it('rollback restores only run state and does not publish to live object stores', () => {
    const beforeAnnotations = useAnnotationStore.getState();
    const beforeCallouts = useCalloutStore.getState();
    const state: MacroMutableState = {
      workingBytes: new Uint8Array([1]), pageCount: 1, selectedPages: [1], currentPage: 1,
      templateVars: { status: 'original' }, logs: [], outputFiles: [],
    };
    const snapshot = beginMacroTransaction(state);
    state.templateVars.status = 'changed';
    state.workingBytes = new Uint8Array([2]);
    rollbackMacroTransaction(state, snapshot);
    expect(state.workingBytes).toEqual(new Uint8Array([1]));
    expect(state.templateVars).toEqual({ status: 'original' });
    expect(useAnnotationStore.getState()).toBe(beforeAnnotations);
    expect(useCalloutStore.getState()).toBe(beforeCallouts);
  });
  it('uses immutable production snapshots without copying large PDF buffers',()=>{
    const bytes=new Uint8Array([1,2,3]);
    const state:MacroMutableState={workingBytes:bytes,pageCount:1,selectedPages:[],templateVars:{},logs:[],outputFiles:[{name:'a.pdf',bytes}]};
    const snapshot=beginMacroTransaction(state,true);
    expect(snapshot.workingBytes).toBe(bytes);expect(snapshot.outputFiles[0].bytes).toBe(bytes);
    state.workingBytes=new Uint8Array([4]);rollbackMacroTransaction(state,snapshot);expect(state.workingBytes).toEqual(bytes);
  });
  it('publishes nested output exactly once', async () => {
    const doc = await PDFDocument.create(); doc.addPage(); doc.addPage();
    const result = await executeMacroRecipe({ id: 'nested', name: 'Nested', steps: [
      { op: 'conditional', condition: { type: 'page_count_gt', value: 0 }, then: [
        { op: 'conditional', condition: { type: 'page_count_gt', value: 0 }, then: [
          { op: 'extract_pages', selector: { mode: 'all' }, outputName: 'extracted.pdf' },
        ] },
      ] },
    ] }, { workingBytes: await doc.save(), fileName: 'base.pdf', pageCount: 2, selectedPages: [] });
    expect(result.success).toBe(true);
    expect(result.outputFiles).toHaveLength(1);
    expect((await PDFDocument.load(result.outputFiles[0].bytes)).getPageCount()).toBe(2);
  });
});
