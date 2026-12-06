import {expect,test,type Page} from '@playwright/test';

// Same-origin pages use actual IndexedDB, OPFS and Web Locks, not a fake
// transaction scheduler. Modules are served by the existing Vite test server.
async function storagePage(page:Page){
  await page.route('**/ir210-storage-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>History storage fixture</title>'}));
  await page.goto('./ir210-storage-fixture');
}

test('competing journal publications compare and commit atomically across tabs',async({page,context})=>{
  const other=await context.newPage();
  await Promise.all([storagePage(page),storagePage(other)]);
  const id='ir210-'+Date.now()+'-'+Math.random().toString(36).slice(2);
  const baseline=await page.evaluate(async id=>{
    const storePath=new URL('./src/adapters/history-journal/IndexedDbHistoryJournalStore.ts',location.href).href;
    const typesPath=new URL('./src/core/document-history/journal/types.ts',location.href).href;
    const {IndexedDbHistoryJournalStore}=await import(storePath);
    const {createInitialHistoryJournalManifest}=await import(typesPath);
    const store=new IndexedDbHistoryJournalStore({id});
    const baseline=createInitialHistoryJournalManifest({journalId:id,revisionStoreId:'revisions',revisionId:'sha256:fixture',fileName:'fixture.pdf'});
    await store.save(baseline);return baseline;
  },id);
  const read=async(target:Page)=>target.evaluate(async id=>{
    const {IndexedDbHistoryJournalStore}=await import(new URL('./src/adapters/history-journal/IndexedDbHistoryJournalStore.ts',location.href).href);
    return new IndexedDbHistoryJournalStore({id}).load(id);
  },id);
  const [expectedA,expectedB]=await Promise.all([read(page),read(other)]);
  expect(expectedA).toEqual(baseline);expect(expectedB).toEqual(baseline);
  const compete=(target:Page,expected:typeof baseline,name:string)=>target.evaluate(async({id,expected,name})=>{
    const {IndexedDbHistoryJournalStore}=await import(new URL('./src/adapters/history-journal/IndexedDbHistoryJournalStore.ts',location.href).href);
    return new IndexedDbHistoryJournalStore({id}).saveIfCurrent(expected,{...expected,fileName:name});
  },{id,expected,name});
  const [wonA,wonB]=await Promise.all([compete(page,expectedA,'a.pdf'),compete(other,expectedB,'b.pdf')]);
  expect(Number(wonA)+Number(wonB)).toBe(1);
  expect((await read(page)).fileName).toBe(wonA?'a.pdf':'b.pdf');
  await other.close();
});

test('a live resource reference in another tab protects backing until release',async({page,context})=>{
  const other=await context.newPage();
  await Promise.all([storagePage(page),storagePage(other)]);
  const assetId=await page.evaluate(async()=>{
    const source=await import(new URL('./src/core/pdf-annotations/nativeClipboardSource.ts',location.href).href);
    source.setNativeResourceReferenceScope('ir210-test',true);
    const result=await source.retainNativeClipboardSource(new TextEncoder().encode('native fixture '+crypto.randomUUID()));
    if(!result.persistent)throw Error('OPFS unavailable in browser fixture');
    return result.assetId;
  });
  const clean=()=>other.evaluate(async()=>{
    const source=await import(new URL('./src/core/pdf-annotations/nativeClipboardSource.ts',location.href).href);
    return source.collectUnreferencedNativeClipboardSources(async()=>new Set<string>(),{minAgeMs:0});
  });
  expect((await clean()).removed).not.toContain(assetId);
  await page.evaluate(async()=>{
    const source=await import(new URL('./src/core/pdf-annotations/nativeClipboardSource.ts',location.href).href);
    source.setNativeResourceReferenceScope('ir210-test',false);
  });
  await expect.poll(async()=> (await clean()).removed.includes(assetId)).toBe(true);
  await other.close();
});
