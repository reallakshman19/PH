import {$getRoot,$createParagraphNode,createEditor,$isElementNode} from 'lexical';
import {$generateNodesFromDOM} from '@lexical/html';
import {ListNode,ListItemNode} from '@lexical/list';
import {HeadingNode,QuoteNode} from '@lexical/rich-text';
import {LinkNode,AutoLinkNode} from '@lexical/link';
import {TableNode,TableRowNode,TableCellNode} from '@lexical/table';
import {CodeNode,CodeHighlightNode} from '@lexical/code';
import {HorizontalRuleNode} from '@lexical/react/LexicalHorizontalRuleNode';
import {sanitizeClipboardHtml} from '@/core/writer-v2/clipboard/sanitizeClipboardHtml';
import {writerInlineStyleImport} from '@/core/writer-v2/clipboard/writerInlineStyleImport';
import {createRichTextBoxElement} from '@/core/writer-v2/writerElementFactory';
import {pdfLib} from '@/core/pdf/lazyPdfLib';
import {readPdfFlowPageBasis} from '@/core/writer-v2/export/pdfFlowPageBasis';
import {throwIfAborted} from '@/core/cancellation/operationCancellation';
import type {MacroStep} from './types';
import type {WriterElementV2} from '@/core/writer-v2/types';

type RichStep=Extract<MacroStep,{op:'place_rich_textbox'}>;
/** Use the same sanitized DOM and Lexical import converters as Writer paste.
 * Images require separate asset ownership, so keep the existing visual fallback. */
export function importWorkflowRichText(step:RichStep):{editorStateJson:string;plainText:string}{
  const doc=new DOMParser().parseFromString(sanitizeClipboardHtml(step.content),'text/html');
  if(doc.body.querySelector('img,svg,math,video,audio,canvas,object,embed'))throw Error('Embedded media needs the original visual representation.');
  const styles=step.styles;
  const wrapper=doc.createElement('div');
  wrapper.style.fontWeight=styles.fontWeight??'normal';
  wrapper.style.fontStyle=styles.fontStyle??'normal';
  wrapper.style.fontFamily=styles.fontFamily??'';
  wrapper.style.fontSize=(styles.fontSize??12)+'px';
  wrapper.style.color=styles.color??'#000000';
  wrapper.append(...doc.body.childNodes);doc.body.append(wrapper);
  const editor=createEditor({namespace:'workflow-writer-import',nodes:[ListNode,ListItemNode,HeadingNode,QuoteNode,LinkNode,AutoLinkNode,TableNode,TableRowNode,TableCellNode,CodeNode,CodeHighlightNode,HorizontalRuleNode],html:{import:writerInlineStyleImport},onError(error){throw error;}});
  let plainText='';
  editor.update(()=>{
    const root=$getRoot();root.clear();
    let paragraph:ReturnType<typeof $createParagraphNode>|undefined;
    for(const node of $generateNodesFromDOM(editor,doc)){
      if($isElementNode(node)&&!node.isInline()){
        paragraph=undefined;
        if(styles.textAlign&&node.getFormatType()==='')node.setFormat(styles.textAlign);
        root.append(node);
      }else{
        if(!paragraph){paragraph=$createParagraphNode();if(styles.textAlign)paragraph.setFormat(styles.textAlign);root.append(paragraph);}
        paragraph.append(node);
      }
    }
    if(!root.getChildrenSize())root.append($createParagraphNode());
    plainText=root.getTextContent();
  },{discrete:true});
  if(!plainText.trim())throw Error('No editable text was imported.');
  return {editorStateJson:JSON.stringify(editor.getEditorState().toJSON()),plainText};
}
export async function prepareWorkflowRichText(bytes:Uint8Array,step:RichStep,pages:number[],fingerprint:string,signal?:AbortSignal):Promise<WriterElementV2[]>{
  const {PDFDocument}=await pdfLib();const doc=await PDFDocument.load(bytes);
  const imported=importWorkflowRichText(step);const elements:WriterElementV2[]=[];
  for(const index of pages){
    throwIfAborted(signal,'prepare editable rich textbox');
    const page=doc.getPage(index);const basis=await readPdfFlowPageBasis(page);
    const height=step.height??80;
    if(basis.rotation!==0||basis.userUnit!==1||basis.x!==0||basis.y!==0||Math.abs(basis.width-page.getWidth())>.025||Math.abs(basis.height-page.getHeight())>.025||step.x<0||step.y<0||step.x+step.width>basis.width||step.y+height>basis.height)throw Error('Page '+(index+1)+': editable textbox geometry differs from the existing visual placement.');
    const element=createRichTextBoxElement({documentFingerprint:fingerprint,pageIndex:index,rect:{x:step.x,y:basis.height-step.y-height,width:step.width,height},text:imported.plainText,editorStateJson:imported.editorStateJson});
    elements.push({...element,style:{...element.style,backgroundColor:step.styles.backgroundColor??'transparent',borderColor:step.styles.borderColor??'#000000',borderWidth:step.styles.borderWidth??0,padding:step.styles.padding??4,opacity:step.styles.opacity??1,fontFamily:step.styles.fontFamily,fontSize:step.styles.fontSize??12,textColor:step.styles.color??'#000000'}});
  }
  return elements;
}
