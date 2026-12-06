import {describe,it,expect} from 'vitest';
import {readLocalRecoveryInventory} from './localRecoveryInventory';
describe('local recovery inventory',()=>{
  it('returns valid revision records and reports corrupt siblings without altering any files',async()=>{
    const file=(raw:string)=>({kind:'file',getFile:async()=>({size:raw.length,text:async()=>raw})});
    const dir={async *entries(){yield ['doc.json',file('{"id":1}')];yield ['doc.json.disputed-a',file('bad')];yield ['foreign.json',file('{"id":2}')];yield ['doc.json.disputed-b',file('{"id":3}')];}} as unknown as FileSystemDirectoryHandle;
    const result=await readLocalRecoveryInventory(dir,n=>n==='doc.json'||n.startsWith('doc.json.disputed-'),raw=>JSON.parse(raw) as {id:number});
    expect(result.records.map(r=>r.value.id)).toEqual([1,3]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('doc.json.disputed-a');
  });
});
