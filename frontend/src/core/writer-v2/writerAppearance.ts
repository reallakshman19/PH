import type { WriterElementV2 } from './types';
import type { WriterElementPatch } from './writerCommands';
import type { AppearanceSnapshot } from '../annotations/appearance';
import type { AppearanceField } from '../annotations/appearanceCapabilities';
import { readWriterCss, readWriterLogicalLength } from './editor/writerParagraphTypography';
import { plainTextFromSerializedEditorState } from './editor/writerEditorState';

const richTypes = new Set<WriterElementV2['type']>(['richTextBox','textCallout','richNote','reviewLabel','textStamp']);
const hex = (v: unknown): v is string => typeof v === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(v);
const color = (v: unknown): v is string => hex(v) || v === 'transparent';
const finite = (v: unknown,min:number,max:number): v is number => typeof v === 'number' && Number.isFinite(v) && v>=min && v<=max;
const font = (v:unknown):v is string => typeof v==='string' && v.length<=200 && /^[a-zA-Z0-9 ,_'".-]+$/.test(v);
type SerializedNode = Record<string,unknown>;
function textNodes(json?:string): {doc: {root:SerializedNode}; nodes: SerializedNode[]} | undefined {
  if(!json)return;
  try {
    const doc=JSON.parse(json);
    if(doc?.root?.type!=='root')return;
    const nodes:SerializedNode[]=[];
    const visit=(n:unknown)=>{
      if(!n||typeof n!=='object'||Array.isArray(n))return;
      const node=n as SerializedNode;
      if(node.type==='text'&&typeof node.text==='string')nodes.push(node);
      if(Array.isArray(node.children))node.children.forEach(visit);
    };
    visit(doc.root);return {doc,nodes};
  }catch{return;}
}
const typography = ['fontSize','fontFamily','textColor'] as const;
const cssNames={fontSize:'font-size',fontFamily:'font-family',textColor:'color'} as const;
function uniformTextProperty(e:WriterElementV2,field:typeof typography[number]):unknown {
  const fallback=e.style[field]??(field==='fontSize'?13:field==='textColor'?'#111827':undefined);
  const nodes=textNodes(e.editorStateJson)?.nodes??[];
  if(!nodes.length)return fallback;
  const values=nodes.map(n=>{
    const css=readWriterCss(typeof n.style==='string'?n.style:undefined),v=css.get(cssNames[field]);
    return v===undefined?fallback:field==='fontSize'?readWriterLogicalLength(v,6,144):v;
  });
  return values.every(v=>Object.is(v,values[0]))?values[0]:undefined;
}
export function captureWriterAppearance(e:WriterElementV2):AppearanceSnapshot {
  const p:AppearanceSnapshot['properties']={};
  const rich=richTypes.has(e.type);
  if(color(e.style.backgroundColor))p.backgroundColor=e.style.backgroundColor;
  if(color(e.style.borderColor))p.borderColor=e.style.borderColor;
  if(finite(e.style.borderWidth,0,144))p.borderWidth=e.style.borderWidth;
  p.opacity=e.style.opacity??1;
  if(rich)for(const field of typography){
    const v=uniformTextProperty(e,field);
    if(field==='fontSize'?finite(v,6,144):field==='fontFamily'?font(v):hex(v))Object.assign(p,{[field]:v});
  }
  return {type:rich?'textbox':'shape-rect',properties:p};
}

/** Update box paint and selected uniform typography, preserving all destination
 * text, links, semantic marks, images, tables, layout and object identity. */
export function planWriterAppearance(source:AppearanceSnapshot,target:WriterElementV2,fields?:readonly AppearanceField[]):WriterElementPatch|undefined {
  if(target.locked||target.hidden)return;
  const selected=(f:AppearanceField)=>!fields||fields.includes(f);
  const p=source.properties, style={...target.style};
  if(selected('backgroundColor')&&source.type!=='comment'&&source.type!=='sticky-note'&&color(p.backgroundColor))style.backgroundColor=p.backgroundColor;
  if(selected('borderColor')&&color(p.borderColor))style.borderColor=p.borderColor;
  if(selected('borderWidth')&&finite(p.borderWidth,0,144))style.borderWidth=p.borderWidth;
  if(selected('opacity')&&finite(p.opacity,0,1))style.opacity=p.opacity;
  const cssPatch=new Map<string,string>();
  if(richTypes.has(target.type)){
    if(selected('fontSize')&&finite(p.fontSize,6,144)){style.fontSize=p.fontSize;cssPatch.set('font-size',p.fontSize+'px');}
    if(selected('fontFamily')&&font(p.fontFamily)){style.fontFamily=p.fontFamily;cssPatch.set('font-family',p.fontFamily);}
    if(selected('textColor')&&hex(p.textColor)){style.textColor=p.textColor;cssPatch.set('color',p.textColor);}
  }
  const patch:WriterElementPatch={};
  if(JSON.stringify(style)!==JSON.stringify(target.style))patch.style=style;
  const serialized=textNodes(target.editorStateJson);
  if(serialized&&cssPatch.size){
    let changed=false;
    for(const node of serialized.nodes){
      const css=readWriterCss(typeof node.style==='string'?node.style:undefined);
      let nodeChanged=false;
      for(const [k,v] of cssPatch)if(css.get(k)!==v){css.set(k,v);nodeChanged=true;}
      if(nodeChanged){changed=true;node.style=[...css].map(([k,v])=>k+': '+v).join('; ');}
    }
    if(changed){
      const json=JSON.stringify(serialized.doc);
      if(plainTextFromSerializedEditorState(json)===plainTextFromSerializedEditorState(target.editorStateJson!))patch.editorStateJson=json;
    }
  }
  return Object.keys(patch).length?patch:undefined;
}
export function matchesWriterAppearance(source:AppearanceSnapshot,target:WriterElementV2,fields:readonly AppearanceField[],sameType:boolean):boolean {
  const actual=captureWriterAppearance(target);
  if(sameType&&source.type!==actual.type)return false;
  const valid=fields.filter(f=>source.properties[f]!==undefined);
  return valid.length>0&&valid.every(f=>actual.properties[f]!==undefined&&String(actual.properties[f]).toLowerCase()===String(source.properties[f]).toLowerCase());
}
