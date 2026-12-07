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
  const openAction=doc.catalog.lookup(name('OpenAction'));
  if(openAction instanceof lib.PDFArray)destination(openAction);
  else if(openAction instanceof lib.PDFDict&&openAction.get(name('S'))===name('GoTo'))destination(openAction.lookup(name('D')));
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

/** Adopt labels by source occurrence. Keep the target's existing page labels
 * and only transfer explicitly available source labels onto the new leaves. */
export function transferCopiedPageLabels(targetLabels:Map<string,Label>|undefined,sourceLabels:Map<string,Label>|undefined,sourcePages:readonly PDFPage[],copies:readonly PDFPage[]):Map<string,Label>|undefined{
  if(!sourceLabels)return targetLabels;
  const result=targetLabels??new Map<string,Label>();
  for(const [index,copy] of copies.entries()){
    const original=sourcePages[index],label=original&&sourceLabels.get(original.ref.toString());
    if(label)result.set(copy.ref.toString(),label);
  }
  return result;
}

/** Resolve local links from the original page dictionaries, not the detached
 * page references that PDFObjectCopier may have recursively copied. Preserve
 * external actions unchanged. Named destinations become exact explicit
 * destinations so donor names cannot collide with destination-document names. */
export function transferCopiedPageLinks(source:PDFDocument,target:PDFDocument,sourcePages:readonly PDFPage[],copies:readonly PDFPage[],lib:Lib):string[]{
  const n=lib.PDFName.of;
  const warnings:string[]=[];
  const project=createCopiedDestinationProjector(source,target,sourcePages,copies,lib);
  for(const [index,copy] of copies.entries()){
    const original=sourcePages[index];if(!original)continue;
    const before=original.node.Annots(),after=copy.node.Annots();
    if(!before||!after)continue;
    if(before.size()!==after.size()){warnings.push('Copied annotation inventory differs; local links on this page require review.');continue;}
    for(let i=0;i<before.size();i++){
      const a=before.lookup(i),b=after.lookup(i);
      if(!(a instanceof lib.PDFDict)||!(b instanceof lib.PDFDict)||a.get(n('Subtype'))!==n('Link'))continue;
      const update=(from:PDFDict,to:PDFDict,key:string,remove:()=>void)=>{
        try{
          const destination=project(from.get(n(key)),original,copy);
          if(destination){to.set(n(key),destination);return;}
        }catch{/* Keep the copied annotation even when its destination cannot be resolved. */}
        remove();
        warnings.push('Copied local link target is outside the available pages or unresolved; link appearance retained without redirecting it.');
      };
      if(a.has(n('Dest')))update(a,b,'Dest',()=>b.delete(n('Dest')));
      const originalAction=a.lookup(n('A')),copiedAction=b.lookup(n('A'));
      if(originalAction instanceof lib.PDFDict&&originalAction.get(n('S'))===n('GoTo')&&copiedAction instanceof lib.PDFDict)
        update(originalAction,copiedAction,'D',()=>b.delete(n('A')));
    }
  }
  return [...new Set(warnings)];
}

function createCopiedDestinationProjector(source:PDFDocument,target:PDFDocument,sourcePages:readonly PDFPage[],copies:readonly PDFPage[],lib:Lib){
  const n=lib.PDFName.of;
  const pageMap=new Map<string,PDFPage>();
  for(const [index,page] of sourcePages.entries())if(copies[index]&&!pageMap.has(page.ref.toString()))pageMap.set(page.ref.toString(),copies[index]);
  const existing=source===target?new Map(target.getPages().map(page=>[page.ref.toString(),page])):undefined;
  let named:Map<string,import('pdf-lib').PDFObject>|undefined;
  const keyText=(value:unknown)=>value instanceof lib.PDFName||value instanceof lib.PDFString||value instanceof lib.PDFHexString?value.decodeText():undefined;
  function namedDestinations(){
    if(named)return named;
    named=new Map();
    const direct=source.catalog.lookup(n('Dests'));
    if(direct instanceof lib.PDFDict)for(const [key,value] of direct.entries())named.set(key.decodeText(),value);
    const names=source.catalog.lookup(n('Names')),root=names instanceof lib.PDFDict?names.lookup(n('Dests')):undefined;
    const seen=new Set<PDFDict>();
    const visit=(node:PDFDict)=>{
      if(seen.has(node))return;seen.add(node);
      const pairs=node.lookup(n('Names'));
      if(pairs instanceof lib.PDFArray)for(let i=0;i+1<pairs.size();i+=2){
        const name=keyText(pairs.lookup(i));if(name!==undefined)named!.set(name,pairs.get(i+1));
      }
      const kids=node.lookup(n('Kids'));
      if(kids instanceof lib.PDFArray)for(let i=0;i<kids.size();i++){const child=kids.lookup(i);if(child instanceof lib.PDFDict)visit(child);}
    };
    if(root instanceof lib.PDFDict)visit(root);
    return named;
  }
  function resolve(value:import('pdf-lib').PDFObject|undefined):import('pdf-lib').PDFArray|undefined{
    const visited=new Set<import('pdf-lib').PDFObject>();
    while(value){
      const object=source.context.lookup(value);
      if(!object||visited.has(object))return undefined;
      visited.add(object);
      if(object instanceof lib.PDFArray)return object;
      if(object instanceof lib.PDFDict){value=object.get(n('D'));continue;}
      const key=keyText(object);
      if(key===undefined)return undefined;
      value=namedDestinations().get(key);
    }
    return undefined;
  }
  function project(value:import('pdf-lib').PDFObject|undefined,original?:PDFPage,copy?:PDFPage){
    const dest=resolve(value);
    if(!dest?.size())return undefined;
    const owner=dest.get(0);
    if(!(owner instanceof lib.PDFRef))return undefined;
    const ref=owner.toString(),page=ref===original?.ref.toString()?copy:pageMap.get(ref)??existing?.get(ref);
    if(!page)return undefined;
    const out=lib.PDFArray.withContext(target.context);
    out.push(page.ref);
    // A PDF destination tail is a view name followed by numbers/null.
    // Copy only those values, never recursively copy the destination page.
    for(let index=1;index<dest.size();index++){
      const item=source.context.lookup(dest.get(index));
      if(!item||(!(item instanceof lib.PDFName)&&!(item instanceof lib.PDFNumber)&&item!==lib.PDFNull))return undefined;
      out.push(item.clone(target.context));
    }
    return out;
  }
  return project;
}

/** Rebuild only the outline hierarchy whose page owners are available.
 * Parent headings with surviving children retain their actual source title
 * and styling; no substitute page destination is manufactured. */
export function transferCopiedOutlines(source:PDFDocument,target:PDFDocument,sourcePages:readonly PDFPage[],copies:readonly PDFPage[],lib:Lib):string[]{
  if(source===target)return [];
  const n=lib.PDFName.of,root=source.catalog.lookup(n('Outlines'));
  if(!(root instanceof lib.PDFDict))return [];
  const project=createCopiedDestinationProjector(source,target,sourcePages,copies,lib);
  const warnings:string[]=[];
  type Node={dict:PDFDict;children:Node[];expanded:boolean};
  const visited=new Set<PDFDict>();
  function read(parent:PDFDict):Node[]{
    const nodes:Node[]=[];
    let item=parent.lookup(n('First'));
    while(item instanceof lib.PDFDict){
      if(visited.has(item)){warnings.push('Cyclic native outline relationship omitted.');break;}
      visited.add(item);
      const children=read(item),title=item.lookup(n('Title'));
      const action=item.lookup(n('A'));
      let destination:import('pdf-lib').PDFArray|undefined;
      try{destination=project(item.get(n('Dest'))??(action instanceof lib.PDFDict&&action.get(n('S'))===n('GoTo')?action.get(n('D')):undefined));}
      catch{warnings.push('Native outline destination could not be resolved.');}
      if(title instanceof lib.PDFString||title instanceof lib.PDFHexString){
        if(destination||children.length){
          const dict=lib.PDFDict.withContext(target.context);
          dict.set(n('Title'),title.clone());
          if(destination)dict.set(n('Dest'),destination);
          else if(item.has(n('Dest'))||item.has(n('A')))warnings.push('Outline parent retained without its unavailable destination.');
          const flags=item.lookup(n('F')),color=item.lookup(n('C'));
          if(flags instanceof lib.PDFNumber)dict.set(n('F'),flags.clone());
          if(color instanceof lib.PDFArray&&color.asArray().every(v=>v instanceof lib.PDFNumber))dict.set(n('C'),color.clone(target.context));
          const count=item.lookup(n('Count'));
          nodes.push({dict,children,expanded:!(count instanceof lib.PDFNumber)||count.asNumber()>=0});
        }else warnings.push('Outline entry with no available local destination omitted; original retained in source PDF.');
      }else{nodes.push(...children);warnings.push('Unnamed outline entry omitted; surviving children retained.');}
      item=item.lookup(n('Next'));
    }
    return nodes;
  }
  const nodes=read(root);
  if(!nodes.length)return [...new Set(warnings)];
  const existingRoot=target.catalog.lookup(n('Outlines'));
  const targetRoot=existingRoot instanceof lib.PDFDict?existingRoot:lib.PDFDict.withContext(target.context);
  if(targetRoot!==existingRoot){
    targetRoot.set(n('Type'),n('Outlines'));
    target.catalog.set(n('Outlines'),target.context.register(targetRoot));
  }
  const raw=target.catalog.get(n('Outlines'));
  const rootRef=raw instanceof lib.PDFRef?raw:target.context.register(targetRoot);
  target.catalog.set(n('Outlines'),rootRef);
  function write(parent:PDFDict,parentRef:PDFRef,items:Node[]):number{
    if(!items.length)return 0;
    const refs=items.map(item=>target.context.register(item.dict));
    let visible=0;
    const prior=parent.get(n('Last'));
    if(prior instanceof lib.PDFRef){
      const last=target.context.lookup(prior);
      if(last instanceof lib.PDFDict){last.set(n('Next'),refs[0]);items[0].dict.set(n('Prev'),prior);}
    }else parent.set(n('First'),refs[0]);
    parent.set(n('Last'),refs[refs.length-1]);
    for(const [i,node] of items.entries()){
      node.dict.set(n('Parent'),parentRef);
      if(i)node.dict.set(n('Prev'),refs[i-1]);
      if(i+1<items.length)node.dict.set(n('Next'),refs[i+1]);
      const childCount=write(node.dict,refs[i],node.children);
      if(childCount)node.dict.set(n('Count'),lib.PDFNumber.of(node.expanded?childCount:-childCount));
      visible+=1+(node.expanded?childCount:0);
    }
    return visible;
  }
  const previous=targetRoot.lookup(n('Count'));
  const count=write(targetRoot,rootRef,nodes);
  targetRoot.set(n('Count'),lib.PDFNumber.of((previous instanceof lib.PDFNumber?Math.abs(previous.asNumber()):0)+count));
  return [...new Set(warnings)];
}
