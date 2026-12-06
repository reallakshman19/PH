import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as nativeResources from '@/core/pdf-annotations/nativeClipboardSource';
import { useAnnotationStore } from './store';
import { useSessionStore } from '../session/store';
import { useToastStore } from '../toast/store';
import type { PageGraph, PageNode } from '../pages/types';
import type { PdfAnnotation } from './types';

function graph(): PageGraph<PageNode> {
  return { pages: [0, 90].map((rotation, index) => ({
    pageId: `p${index + 1}`, documentKey: 'doc', originalPageNumber: index + 1,
    currentIndex: index, width: 400, height: 500, rotation: rotation as 0 | 90,
  })) };
}

function markup(source: 'draft' | 'native'): PdfAnnotation {
  return { id: 'a', type: 'underline', pageNumber: 1,
    rect: { x: 10, y: 20, width: 100, height: 20 },
    data: { textMarkupQuads: [0, 0, 1, 0, 0, 1, 1, 1], ...(source === 'draft'
      ? { nativeMarkupDraft: { basisRotation: 0, turns: 1 } }
      : { nativeSourceRef: '5 0 R', nativeOriginalName: 'a', nativeMarkupRotationSourceHash: 'source' }) },
    createdAt: 1, updatedAt: 1 };
}

function copy(source: 'draft' | 'native') {
  useAnnotationStore.getState().setAnnotations([markup(source)]);
  useAnnotationStore.getState().setSelection(['a']);
  useAnnotationStore.getState().copySelection();
}

describe('markup clipboard page safety', () => {
  beforeEach(() => {
    useAnnotationStore.setState({ annotations: [], selectedAnnotationIds: [], activeAnnotationId: null,
      clipboard: [], clipboardDocumentKey: null, clipboardPageSnapshot: null });
    useToastStore.setState({ toasts: [] });
    useSessionStore.getState().clearDocument();
    useSessionStore.setState({ documentKey: 'doc', pageGraph: graph() });
  });

  it.each(['draft', 'native'] as const)('pastes %s markup when page identities and rotations match', (source) => {
    copy(source);
    // A fresh graph object with the same page identity is not a page change.
    useSessionStore.setState({ pageGraph: graph() });
    useAnnotationStore.getState().pasteClipboard(2);
    const pasted = useAnnotationStore.getState().annotations[1];
    expect(pasted.pageNumber).toBe(2);
    expect(pasted.pageId).toBe('p2');
    if (source === 'draft') expect(pasted.data.nativeMarkupDraft).toEqual({ basisRotation: 90, turns: 1 });
    else expect(pasted.data.nativeMarkupPreviewOffset).toBe(3);
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it.each(['draft', 'native'] as const)('rejects %s markup when page layout changes before paste', (source) => {
    const changes = [
      (value: PageGraph<PageNode>) => { value.pages[0].rotation = 90; },
      (value: PageGraph<PageNode>) => { value.pages[1].rotation = 180; },
      (value: PageGraph<PageNode>) => { value.pages.reverse(); value.pages.forEach((p, i) => { p.currentIndex = i; }); },
      (value: PageGraph<PageNode>) => { value.pages.pop(); },
      (value: PageGraph<PageNode>) => { value.pages.push({ ...value.pages[0], pageId: 'p3', currentIndex: 2 }); },
      (value: PageGraph<PageNode>) => { value.pages[0].width = 401; },
    ];
    for (const change of changes) {
      useSessionStore.setState({ pageGraph: graph() }); copy(source);
      const changed = graph(); change(changed); useSessionStore.setState({ pageGraph: changed });
      const before = useAnnotationStore.getState().annotations;
      useAnnotationStore.getState().pasteClipboard(2);
      expect(useAnnotationStore.getState().annotations).toBe(before);
      expect(useToastStore.getState().toasts.at(-1)?.title).toBe('Copy markup again');
    }
  });

  it.each(['draft', 'native'] as const)('rejects %s markup with missing page information or a changed document', (source) => {
    copy(source); useSessionStore.setState({ pageGraph: null });
    useAnnotationStore.getState().pasteClipboard(2);
    expect(useAnnotationStore.getState().annotations).toHaveLength(1);
    expect(useToastStore.getState().toasts.at(-1)?.title).toBe('Copy markup again');
    useSessionStore.setState({ pageGraph: graph() }); copy(source);
    useSessionStore.setState({ documentKey: 'another-doc' });
    useAnnotationStore.getState().pasteClipboard(2);
    expect(useAnnotationStore.getState().annotations).toHaveLength(1);
    expect(useToastStore.getState().toasts.at(-1)?.title).toBe('Copy markup again');
  });

  it('pastes compatible siblings when native markup cannot be copied across documents', () => {
    const store = useAnnotationStore.getState();
    const standalone: PdfAnnotation = { ...markup('draft'), id:'box', type:'shape-rect', data:{borderColor:'#123456'} };
    store.setAnnotations([markup('native'), standalone]);
    store.setSelection(['a','box']);
    store.copySelection();
    const targetGraph = graph();
    targetGraph.pages = targetGraph.pages.map(p => ({...p,documentKey:'other',pageId:'other-'+p.pageId}));
    useSessionStore.setState({documentKey:'other',pageGraph:targetGraph});
    store.setAnnotations([]);
    store.pasteClipboard(2);
    const state = useAnnotationStore.getState();
    expect(state.annotations).toHaveLength(1);
    expect(state.annotations[0]).toMatchObject({type:'shape-rect',pageNumber:2,pageId:'other-p2'});
    expect(state.annotations[0].data.nativeCopySource).toBeUndefined();
    expect(state.clipboard).toHaveLength(2);
    expect(useToastStore.getState().toasts.at(-1)?.title).toBe('Clipboard items retained');
  });

  it('recreates an app markup draft with the original display orientation in a different PDF',()=>{
    copy('draft');
    const target=graph();
    target.pages=target.pages.map(p=>({...p,documentKey:'other',pageId:'other-'+p.pageId}));
    useSessionStore.setState({documentKey:'other',pageGraph:target});
    useAnnotationStore.getState().setAnnotations([]);
    useAnnotationStore.getState().pasteClipboard(2);
    const pasted=useAnnotationStore.getState().annotations[0];
    expect(pasted.data.nativeCopySource).toBeUndefined();
    expect(pasted.data.nativeMarkupDraft).toEqual({basisRotation:90,turns:1});
    expect(pasted.data.textMarkupQuads).toEqual(markup('draft').data.textMarkupQuads);
  });

  it('recreates verified generated native rectangles without source refs on a different document', () => {
    const store = useAnnotationStore.getState();
    const item: PdfAnnotation = {...markup('native'),id:'generated-box',type:'shape-rect',
      data:{nativeSourceRef:'5 0 R',nativeOriginalName:'generated-box',nativeBoxShapeImported:true,
        nativeBoxShapeHasAppearance:true,nativeBoxShapeGenerated:true,nativeBoxShapeSourceHash:'source',borderColor:'#123456'}};
    store.setAnnotations([item]); store.setSelection([item.id]); store.copySelection();
    const target = graph(); target.pages = target.pages.map(p=>({...p,documentKey:'other',pageId:'other-'+p.pageId}));
    useSessionStore.setState({documentKey:'other',pageGraph:target});
    store.setAnnotations([]); store.pasteClipboard(2);
    const pasted = useAnnotationStore.getState().annotations[0];
    expect(pasted).toMatchObject({type:'shape-rect',pageId:'other-p2',rect:{x:28,y:38,width:100,height:20},data:{borderColor:'#123456'}});
    expect(Object.keys(pasted.data).some(key=>key.startsWith('native'))).toBe(false);
    expect(pasted.id).not.toBe(item.id);
  });

  it.each(['reorder','delete','rotate','selection','switch','resize'] as const)('resolves async native paste by stable destination identity: %s', async operation=>{
    const store=useAnnotationStore.getState();
    const item:PdfAnnotation={...markup('native'),id:'foreign-stamp',type:'stamp',data:{
      nativeStampAppearanceKind:'imported',nativeCopySource:{assetId:'a'.repeat(64),pageNumber:1,nativeName:'foreign',requiresSource:true},
    }};
    store.setAnnotations([item]);store.setSelection([item.id]);store.copySelection();
    const target=graph();
    target.pages=target.pages.map(page=>({...page,pageId:'target-'+page.pageId,documentKey:'target'}));
    useSessionStore.setState({documentKey:'target',pageGraph:target});
    store.setAnnotations([]);
    let resume!:()=>void;let entered!:()=>void;
    const ready=new Promise<void>(resolve=>{entered=resolve;});
    const pending=new Promise<void>(resolve=>{resume=resolve;});
    const spy=vi.spyOn(nativeResources,'ensureNativeClipboardSourcePersistent').mockImplementationOnce(async()=>{entered();await pending;return true;});
    try{
      const paste=store.pasteClipboard(1);
      await ready;
      const next={pages:target.pages.map(page=>({...page}))};
      if(operation==='reorder')next.pages.reverse();
      if(operation==='delete')next.pages.shift();
      if(operation==='rotate')next.pages[0].rotation=90;
      next.pages.forEach((page,index)=>{page.currentIndex=index;});
      if (operation === 'resize') next.pages[0].width += 10;
      useSessionStore.setState({pageGraph:next});
      if (operation === 'switch') useSessionStore.getState().clearDocument();
      if (operation === 'selection') {
        store.setAnnotations([{...markup('draft'), id:'newer-selection'}]);
        store.setSelection(['newer-selection']);
      }
      resume();
      const result=await paste;
      expect(result.committed).toBe(!['delete','switch','resize'].includes(operation));
      const pasted=useAnnotationStore.getState().annotations;
      if(operation==='reorder')expect(pasted[0]).toMatchObject({pageId:'target-p1',pageNumber:2});
      else if(operation==='rotate')expect(pasted[0]).toMatchObject({pageId:'target-p1',pageNumber:1,rect:{x:442,y:28,width:20,height:100}});
      else if (operation === 'selection') {
        expect(pasted).toHaveLength(2);
        expect(useAnnotationStore.getState().selectedAnnotationIds).toEqual(['newer-selection']);
      } else expect(pasted).toHaveLength(0);
      expect(useAnnotationStore.getState().clipboard).toHaveLength(1);
    }finally{resume();spy.mockRestore();}
  });

  it('requires a fresh copy after a layout change but accepts one after undo restores the graph', () => {
    copy('draft'); const original = graph(); const changed = graph(); changed.pages[0].rotation = 90;
    useSessionStore.setState({ pageGraph: changed }); useAnnotationStore.getState().pasteClipboard(2);
    expect(useAnnotationStore.getState().annotations).toHaveLength(1);
    useSessionStore.setState({ pageGraph: original }); useAnnotationStore.getState().pasteClipboard(2);
    expect(useAnnotationStore.getState().annotations).toHaveLength(2);
  });
});
