import {describe,it,expect} from 'vitest';
import {PDFDocument} from 'pdf-lib';
import {importWorkflowRichText,prepareWorkflowRichText} from './workflowRichText';
import type {MacroStep} from './types';
const step:Extract<MacroStep,{op:'place_rich_textbox'}>={op:'place_rich_textbox',representation:'editable',x:20,y:30,width:200,height:80,content:'<p><strong>Valve</strong> <em>review</em></p>',styles:{fontSize:12,color:'#123456'}};
describe('editable workflow rich text',()=>{
  it('uses semantic Lexical text nodes and keeps formatting',()=>{
    const imported=importWorkflowRichText(step);
    expect(imported.plainText).toContain('Valve review');
    expect(imported.editorStateJson).toContain('"format":1');
    expect(imported.editorStateJson).toContain('"format":2');
  });
  it('creates editable textbox at the correct native page coordinates',async()=>{
    const doc=await PDFDocument.create();doc.addPage([400,600]);
    const [element]=await prepareWorkflowRichText(await doc.save(),step,[0],'doc');
    expect(element.type).toBe('richTextBox');
    expect(element.rect).toEqual({x:20,y:490,width:200,height:80});
    expect(element.plainText).toContain('Valve');
  });
});
