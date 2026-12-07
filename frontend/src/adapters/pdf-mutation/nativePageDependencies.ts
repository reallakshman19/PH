type PDFDocument=import('pdf-lib').PDFDocument;
type PDFDict=import('pdf-lib').PDFDict;
type PDFRef=import('pdf-lib').PDFRef;
type PDFPage=import('pdf-lib').PDFPage;
import type {PdfMutationPageLabelEntry,PdfMutationPageLabelStyle} from '@/core/pdf-mutation/types';
import {applyPdfLibPageLabels} from './pdfLibPageLabels';
type Lib=typeof import('pdf-lib');
type Label=Omit<PdfMutationPageLabelEntry,'startPageIndex'>;
const styles:Record<string,PdfMutationPageLabelStyle>={D:'decimal',r:'roman-lower',R:'roman-upper',a:'letters-lower',A:'letters-upper'};
export function capturePageLabels(doc:PDFDocument,lib:Lib):Map<string,Label>|undefined{
  const name=lib.PDFName.of,tree=doc.catalog.lookup(name('PageLabels'));
  if(!(tree instanceof lib.PDFDict))return undefined;
  const entries:{index:number;label:Label}[]=[];
  const seen=new Set<PDFDict>();
  function visit(node:PDFDict){
    if(seen.has(node))return;seen.add(node);
    const nums=node.lookup(name('Nums'));
    if(nums instanceof lib.PDFArray)for(let i=0;i+1<nums.size();i+=2){
      const index=nums.lookup(i),dict=nums.lookup(i+1);
      if(!(index instanceof lib.PDFNumber)||!(dict instanceof lib.PDFDict))continue;
      const style=dict.lookup(name('S')),prefix=dict.lookup(name('P')),start=dict.lookup(name('St'));
      entries.push({index:index.asNumber(),label:{style:style instanceof lib.PDFName?styles[style.decodeText()]:undefined,prefix:prefix instanceof lib.PDFString||prefix instanceof lib.PDFHexString?prefix.decodeText():undefined,startNumber:start instanceof lib.PDFNumber?start.asNumber():1}});
    }
    const kids=node.lookup(name('Kids'));
    if(kids instanceof lib.PDFArray)for(let i=0;i<kids.size();i++){const child=kids.lookup(i);if(child instanceof lib.PDFDict)visit(child);}
  }
  visit(tree);entries.sort((a,b)=>a.index-b.index);if(!entries.length)return undefined;
  const labels=new Map<string,Label>();let cursor=0,current={index:0,label:{style:'decimal',startNumber:1} as Label};
  for(const [index,page] of doc.getPages().entries()){
    while(cursor<entries.length&&entries[cursor].index<=index)current=entries[cursor++];
    labels.set(page.ref.toString(),{...current.label,startNumber:(current.label.startNumber??1)+index-current.index});
  }
  return labels;
}
export function restorePageLabels(doc:PDFDocument,lib:Lib,labels:Map<string,Label>|undefined){
  if(!labels)return;
  const entries:PdfMutationPageLabelEntry[]=[];let previous:PdfMutationPageLabelEntry|undefined;
  for(const [index,page] of doc.getPages().entries()){
    const label=labels.get(page.ref.toString())??{style:'decimal' as const,startNumber:index+1};
    if(!(previous&&previous.style===label.style&&previous.prefix===label.prefix&&(!label.style||(previous.startNumber??1)+index-previous.startPageIndex===(label.startNumber??1)))){previous={...label,startPageIndex:index};entries.push(previous);}
  }
  applyPdfLibPageLabels(doc,lib,entries);
}
export function hasPageWidgets(page:PDFPage,lib:Lib):boolean{
  const annots=page.node.Annots();if(!annots)return false;
  for(let i=0;i<annots.size();i++){const item=annots.lookup(i);if(item instanceof lib.PDFDict&&item.get(lib.PDFName.of('Subtype'))===lib.PDFName.of('Widget'))return true;}
  return false;
}
/** Explicit local destinations only, not remote-document GoToR targets. */
export function reconcileLocalPageDestinations(doc:PDFDocument,lib:Lib,removed:PDFRef,replacement?:PDFRef):number{
  const name=lib.PDFName.of,seen=new Set<unknown>();let affected=0;
  function destination(value:unknown){
    if(!value||seen.has(value))return;seen.add(value);
    if(value instanceof lib.PDFArray){if(value.size()&&value.get(0)===removed){affected++;if(replacement)value.set(0,replacement);}}
    else if(value instanceof lib.PDFDict)destination(value.lookup(name('D')));
  }
  for(const [,object] of doc.context.enumerateIndirectObjects()){
    if(!(object instanceof lib.PDFDict))continue;
    destination(object.lookup(name('Dest')));
    if(object.get(name('S'))===name('GoTo'))destination(object.lookup(name('D')));
    const action=object.lookup(name('A'));
    if(action instanceof lib.PDFDict&&action.get(name('S'))===name('GoTo'))destination(action.lookup(name('D')));
  }
  const direct=doc.catalog.lookup(name('Dests'));
  if(direct instanceof lib.PDFDict)for(const [,value] of direct.entries())destination(doc.context.lookup(value));
  const names=doc.catalog.lookup(name('Names')),root=names instanceof lib.PDFDict?names.lookup(name('Dests')):undefined;
  const visited=new Set<PDFDict>();
  function visit(node:PDFDict){
    if(visited.has(node))return;visited.add(node);
    const array=node.lookup(name('Names'));
    if(array instanceof lib.PDFArray)for(let i=1;i<array.size();i+=2)destination(array.lookup(i));
    const kids=node.lookup(name('Kids'));
    if(kids instanceof lib.PDFArray)for(let i=0;i<kids.size();i++){const child=kids.lookup(i);if(child instanceof lib.PDFDict)visit(child);}
  }
  if(root instanceof lib.PDFDict)visit(root);return affected;
}
