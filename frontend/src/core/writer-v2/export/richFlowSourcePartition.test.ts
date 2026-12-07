import {describe,it,expect} from 'vitest';
import {sliceRichFlowSource} from './richTextRenderer';
describe('rich flow source partition',()=>{
  const paragraph={type:'paragraph',version:1,format:'left',children:[{type:'text',version:1,text:'First ',format:1},{type:'link',version:1,url:'https://example.com',children:[{type:'text',version:1,text:'link',format:2}]}]};
  const heading={type:'heading',version:1,tag:'h2',children:[{type:'text',version:1,text:'Second',format:0}]};
  const state=JSON.stringify({root:{type:'root',version:1,children:[paragraph,heading]}});
  it('preserves exact rich editor nodes and links without reconstructing painted text',()=>{
    const first=sliceRichFlowSource(state,[0])!;
    expect(JSON.parse(first.editorStateJson).root.children).toEqual([paragraph]);
    expect(first.plainText).toBe('First link');
    expect(first.blockCount).toBe(2);
    expect(JSON.parse(sliceRichFlowSource(state,[1])!.editorStateJson).root.children).toEqual([heading]);
  });
  it('rejects duplicated or unavailable source blocks and unsupported top-level content',()=>{
    expect(sliceRichFlowSource(state,[0,0])).toBeUndefined();
    expect(sliceRichFlowSource(state,[2])).toBeUndefined();
    expect(sliceRichFlowSource(JSON.stringify({root:{children:[{type:'inline-image',src:'image'}]}}),[0])).toBeUndefined();
  });
});
