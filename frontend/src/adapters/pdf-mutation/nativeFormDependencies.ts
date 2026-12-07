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
export function adoptCopiedFormWidgets(doc:Doc,pages:readonly Page[],lib:Lib,source?:Doc,sourcePages?:readonly Page[]):string[]{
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
    const original=rootName(dict);
    if(original!==undefined){
      let name=original,ordinal=2;
      while(existing.has(name))name=original+'__'+ordinal++;
      existing.add(name);
      if(name!==original)dict.set(n('T'),lib.PDFHexString.fromText(name));
    }else warnings.push('Imported field has no source name; its original unnamed field retained.');
    dict.delete(n('Parent'));
    root.fields.push(ref);
  }
  if(source&&sourcePages)warnings.push(...transferFormResources(source,doc,sourcePages,pages,[...imported.values()],lib));
  else warnings.push('Imported field resource provenance unavailable; existing widget appearances retained.');
  return [...new Set(warnings)];
}

/** Transfer original global resources and inherited appearance instructions.
 * Do not generate a font, value, field name or appearance to fill missing data. */
function transferFormResources(source:Doc,target:Doc,originals:readonly Page[],copies:readonly Page[],roots:readonly Ref[],lib:Lib):string[]{
  const n=lib.PDFName.of,warnings:string[]=[];
  const from=formFields(source,lib,false),to=formFields(target,lib,true)!;
  if(!from)return ['Source AcroForm dictionary unavailable; original widget appearances retained.'];
  const copier=source===target?undefined:lib.PDFObjectCopier.for(source.context,target.context);
  const copy=(object:Obj)=>copier?copier.copy(object):object;
  const fieldMap=new Map<string,Ref>();
  // Pair original and copied widget ancestry, including intermediate fields.
  for(const [index,page] of originals.entries()){
    const original=page.node.Annots(),dest=copies[index]?.node.Annots();
    if(!original||!dest||original.size()!==dest.size())continue;
    for(let i=0;i<original.size();i++){
      let a=original.get(i),b=dest.get(i);
      const seen=new Set<string>();
      while(a instanceof lib.PDFRef&&b instanceof lib.PDFRef&&!seen.has(a.toString())){
        const old=source.context.lookup(a),next=target.context.lookup(b);
        if(!(old instanceof lib.PDFDict)||!(next instanceof lib.PDFDict))break;
        if(seen.size===0&&old.get(n('Subtype'))!==n('Widget'))break;
        seen.add(a.toString());fieldMap.set(a.toString(),b);
        a=old.get(n('Parent'))!;b=next.get(n('Parent'))!;
      }
    }
  }
  const fontNames=new Map<string,string>();
  const sourceResources=from.form.lookup(n('DR'));
  if(source!==target&&sourceResources instanceof lib.PDFDict){
    const existingResources=to.form.lookup(n('DR'));
    const targetResources=existingResources instanceof lib.PDFDict?existingResources:lib.PDFDict.withContext(target.context);
    if(targetResources!==existingResources)to.form.set(n('DR'),targetResources);
    for(const [category,resource] of sourceResources.entries()){
      const dict=source.context.lookup(resource);
      if(!(dict instanceof lib.PDFDict)){
        if(!targetResources.has(category))targetResources.set(category,copy(resource));
        else warnings.push('Conflicting non-dictionary form resource retained from destination: '+category.decodeText());
        continue;
      }
      const existingCategory=targetResources.lookup(category);
      if(existingCategory&&!(existingCategory instanceof lib.PDFDict)){warnings.push('Conflicting form resource category: '+category.decodeText());continue;}
      const dest=existingCategory instanceof lib.PDFDict?existingCategory:lib.PDFDict.withContext(target.context);
      if(dest!==existingCategory)targetResources.set(category,dest);
      for(const [key,value] of dict.entries()){
        const name=key.decodeText();
        let actual=key;
        if(dest.has(key)){
          if(category!==n('Font')){warnings.push('Conflicting form resource retained from destination: '+name);continue;}
          let index=2;
          while(dest.has(n(name+'__'+index)))index++;
          actual=n(name+'__'+index);
          fontNames.set(key.asString(),actual.asString());
        }
        dest.set(actual,copy(value));
      }
    }
  }
  const rewrite=(value:Obj):Obj=>{
    if(!(value instanceof lib.PDFString||value instanceof lib.PDFHexString)||!fontNames.size)return value.clone(target.context);
    // Only the font operand of Tf is renamed. Preserve size, colors and
    // remaining source appearance operators exactly.
    const original=value.decodeText();
    const updated=original.replace(/(\/[^\s<>\[\](){}%/]+)(\s+[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s+Tf\b)/g,(_match,name:string,tail:string)=>(fontNames.get(name)??name)+tail);
    return updated===original?value.clone():lib.PDFHexString.fromText(updated);
  };
  const seen=new Set<string>();
  const walk=(ref:Ref,isRoot:boolean)=>{
    if(seen.has(ref.toString()))return;seen.add(ref.toString());
    const dict=target.context.lookup(ref);
    if(!(dict instanceof lib.PDFDict))return;
    const own=dict.lookup(n('DA')),global=from.form.lookup(n('DA'));
    if(own instanceof lib.PDFString||own instanceof lib.PDFHexString){
      if(fontNames.size)dict.set(n('DA'),rewrite(own));
    }else if(isRoot&&(global instanceof lib.PDFString||global instanceof lib.PDFHexString)){
      dict.set(n('DA'),rewrite(global));
    }
    const kids=dict.lookup(n('Kids'));
    if(kids instanceof lib.PDFArray)for(let i=0;i<kids.size();i++){const child=kids.get(i);if(child instanceof lib.PDFRef)walk(child,false);}
  };
  for(const ref of roots)walk(ref,true);
  const calculation=from.form.lookup(n('CO'));
  if(calculation instanceof lib.PDFArray){
    const priorOrder=to.form.lookup(n('CO'));
    const order=priorOrder instanceof lib.PDFArray?priorOrder:lib.PDFArray.withContext(target.context);
    if(order!==priorOrder)to.form.set(n('CO'),order);
    const existing=new Set(order.asArray().map(String));
    for(const item of calculation.asArray()){
      const mapped=fieldMap.get(item.toString());
      if(mapped&&!existing.has(mapped.toString())){order.push(mapped);existing.add(mapped.toString());}
      else if(!mapped&&source!==target)warnings.push('A source calculation-order field is outside the copied pages.');
    }
    if(source!==target)warnings.push('Copied calculation order retained; scripts referring to renamed or excluded fields require review.');
  }
  if(from.form.has(n('XFA')))warnings.push('Source XFA data was not migrated; widget appearances retained.');
  if(from.form.has(n('SigFlags')))warnings.push('Source signature validity is not transferable to a modified PDF.');
  return [...new Set(warnings)];
}
