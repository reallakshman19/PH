type Doc=import('pdf-lib').PDFDocument;
type Page=import('pdf-lib').PDFPage;
type Dict=import('pdf-lib').PDFDict;
type Ref=import('pdf-lib').PDFRef;
type Obj=import('pdf-lib').PDFObject;
type Lib=typeof import('pdf-lib');

function widgets(pages:readonly Page[],lib:Lib):Map<string,Ref>{
  const out=new Map<string,Ref>(),n=lib.PDFName.of;
  for(const page of pages){
    const annots=page.node.Annots();
    if(!annots)continue;
    for(let i=0;i<annots.size();i++){
      const ref=annots.get(i),dict=annots.lookup(i);
      if(ref instanceof lib.PDFRef&&dict instanceof lib.PDFDict&&dict.get(n('Subtype'))===n('Widget'))out.set(ref.toString(),ref);
    }
  }
  return out;
}
function formFields(doc:Doc,lib:Lib,create:boolean){
  const n=lib.PDFName.of;
  const existing=doc.catalog.lookup(n('AcroForm'));
  let form:Dict;
  if(existing instanceof lib.PDFDict)form=existing;
  else{
    if(!create)return undefined;
    form=lib.PDFDict.withContext(doc.context);
    doc.catalog.set(n('AcroForm'),doc.context.register(form));
  }
  const existingFields=form.lookup(n('Fields'));
  let fields:import('pdf-lib').PDFArray;
  if(existingFields instanceof lib.PDFArray)fields=existingFields;
  else{
    if(!create)return undefined;
    fields=lib.PDFArray.withContext(doc.context);form.set(n('Fields'),fields);
  }
  return {form,fields};
}
/** Remove only field branches that belonged to deleted widgets. Existing
 * non-widget terminal fields and unrelated branches retain their identity. */
export function removePageFormWidgets(doc:Doc,pages:readonly Page[],lib:Lib):void{
  const removed=widgets(pages,lib);
  if(!removed.size)return;
  const root=formFields(doc,lib,false);if(!root)return;
  const n=lib.PDFName.of;
  const seen=new Set<string>();
  function prune(obj:Obj):{remove:boolean;changed:boolean}{
    const id=obj.toString();
    if(seen.has(id))return {remove:false,changed:false};seen.add(id);
    if(removed.has(id))return {remove:true,changed:true};
    const dict=doc.context.lookup(obj);
    if(!(dict instanceof lib.PDFDict))return {remove:false,changed:false};
    const kids=dict.lookup(n('Kids'));
    if(!(kids instanceof lib.PDFArray))return {remove:false,changed:false};
    let changed=false;
    for(let i=kids.size()-1;i>=0;i--){
      const result=prune(kids.get(i));changed||=result.changed;
      if(result.remove)kids.remove(i);
    }
    return {remove:changed&&kids.size()===0,changed};
  }
  for(let i=root.fields.size()-1;i>=0;i--)if(prune(root.fields.get(i)).remove)root.fields.remove(i);
}
/** The page copier already imported the native field objects reachable via
 * Widget/Parent. Adopt those objects, prune unselected sibling widgets,
 * and namespace imported roots to avoid accidentally sharing field values. */
export function adoptCopiedFormWidgets(doc:Doc,pages:readonly Page[],lib:Lib):string[]{
  const owned=widgets(pages,lib);
  if(!owned.size)return [];
  const n=lib.PDFName.of,root=formFields(doc,lib,true)!;
  const warnings:string[]=[];
  const existing=new Set<string>();
  const rootName=(dict:Dict)=>{
    const t=dict.lookup(n('T'));
    return t instanceof lib.PDFString||t instanceof lib.PDFHexString?t.decodeText():undefined;
  };
  for(let i=0;i<root.fields.size();i++){
    const d=root.fields.lookup(i);
    if(d instanceof lib.PDFDict){const name=rootName(d);if(name!==undefined)existing.add(name);}
  }
  const imported=new Map<string,Ref>();
  const retained=new Set<string>(owned.keys());
  for(const ref of owned.values()){
    let cursor=ref;
    const seen=new Set<string>();
    while(true){
      if(seen.has(cursor.toString())){warnings.push('Cyclic copied field parent relationship retained for recovery.');break;}
      seen.add(cursor.toString());retained.add(cursor.toString());
      const dict=doc.context.lookup(cursor);
      if(!(dict instanceof lib.PDFDict))break;
      const parent=dict.get(n('Parent'));
      if(!(parent instanceof lib.PDFRef)){imported.set(cursor.toString(),cursor);break;}
      cursor=parent;
    }
  }
  const visited=new Set<string>();
  function prune(ref:Ref){
    if(visited.has(ref.toString()))return;visited.add(ref.toString());
    const dict=doc.context.lookup(ref);
    if(!(dict instanceof lib.PDFDict))return;
    const kids=dict.lookup(n('Kids'));
    if(kids instanceof lib.PDFArray)for(let i=kids.size()-1;i>=0;i--){
      const child=kids.get(i);
      if(!(child instanceof lib.PDFRef)||!retained.has(child.toString()))kids.remove(i);
      else prune(child);
    }
  }
  for(const ref of imported.values()){
    const dict=doc.context.lookup(ref);
    if(!(dict instanceof lib.PDFDict))continue;
    prune(ref);
    const original=rootName(dict)??'ImportedField';
    let name=original,ordinal=2;
    while(existing.has(name))name=original+'__'+ordinal++;
    existing.add(name);
    if(name!==original||rootName(dict)===undefined)dict.set(n('T'),lib.PDFHexString.fromText(name));
    dict.delete(n('Parent'));
    root.fields.push(ref);
  }
  // Appearance streams remain attached to widgets. Global default resources,
  // calculation order, XFA and signature semantics require separate handling.
  warnings.push('Imported native form fields retain their widget appearances; document-level form resources and calculation rules may require review.');
  return [...new Set(warnings)];
}
