import { describe, expect, it } from 'vitest';
import { captureWriterAppearance, planWriterAppearance } from './writerAppearance';
import { createPlainTextEditorStateJson } from './editor/writerEditorState';
import type { WriterElementV2 } from './types';
const item:WriterElementV2={id:'destination',documentFingerprint:'doc',pageIndex:0,type:'richTextBox',rect:{x:1,y:2,width:100,height:80},plainText:'Destination content',editorStateJson:createPlainTextEditorStateJson('Destination content'),style:{zIndex:7,fontSize:13,borderWidth:1},createdAt:'a',updatedAt:'a',locked:false,hidden:false};
describe('Writer appearance adapter',()=>{
  it('retains content and layout while updating rich typography and box style',()=>{
    const patch=planWriterAppearance({type:'textbox',properties:{fontSize:18,textColor:'#ff0000',borderColor:'#0000ff',opacity:0}},item);
    expect(patch?.style).toMatchObject({zIndex:7,fontSize:18,textColor:'#ff0000',opacity:0});
    expect(patch?.rect).toBeUndefined();expect(patch?.plainText).toBeUndefined();
    const node=JSON.parse(patch!.editorStateJson!).root.children[0].children[0];
    expect(node.text).toBe('Destination content');expect(node.style).toContain('font-size: 18px');
    expect(captureWriterAppearance({...item,...patch}).properties.fontSize).toBe(18);
    expect(planWriterAppearance({type:'textbox',properties:{fontSize:18}},{...item,locked:true})).toBeUndefined();
  });
});
