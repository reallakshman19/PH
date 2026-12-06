type Lib=typeof import('pdf-lib');
type Doc=import('pdf-lib').PDFDocument;
type Dict=import('pdf-lib').PDFDict;
type ObjectValue=import('pdf-lib').PDFObject;

/** Transfer only the selected annotation graph and its reachable resources.
 * Page pointers are ownership links, not artwork. Work on an isolated parsed
 * donor; reject references to unrelated roots or document-dependent actions. */
export function copyNativeResourceDictionaries(source:Doc,destination:Doc,roots:readonly Dict[],lib:Lib):Map<Dict,Dict>{
  const name=lib.PDFName.of;
  const allowed=new Set<Dict>(roots);
  for(const root of roots){
    const popup=root.lookupMaybe(name('Popup'),lib.PDFDict);
    if(popup)allowed.add(popup);
  }
  const owners=new Map<Dict,ObjectValue>();
  for(const dict of allowed){const p=dict.get(name('P'));if(p){owners.set(dict,p);dict.delete(name('P'));}}
  try{
    const visited=new Set<ObjectValue>();
    const pending:ObjectValue[]=[...allowed];
    while(pending.length){
      const input=pending.pop()!;
      const value=input instanceof lib.PDFRef?source.context.lookup(input):input;
      if(!value)throw new Error('Native resource graph contains an unresolved PDF reference.');
      if(visited.has(value))continue;visited.add(value);
      if(value instanceof lib.PDFArray){for(const child of value.asArray())pending.push(child);continue;}
      const dict=value instanceof lib.PDFStream?value.dict:value instanceof lib.PDFDict?value:null;
      if(!dict)continue;
      const type=dict.lookupMaybe(name('Type'),lib.PDFName)?.decodeText();
      if(type==='Page'||type==='Pages'||type==='Catalog')throw new Error('Native appearance depends on a donor document/page graph.');
      if(type==='Annot'&&!allowed.has(dict))throw new Error('Native appearance references an unrelated annotation.');
      if(allowed.has(dict)&&['A','AA','Dest','OC'].some(key=>dict.has(name(key))))
        throw new Error('Native annotation has document-dependent actions or optional content.');
      for(const [,child] of dict.entries())pending.push(child);
    }
    const copier=lib.PDFObjectCopier.for(source.context,destination.context);
    return new Map([...allowed].map(dict=>[dict,copier.copy(dict) as Dict]));
  }finally{for(const [dict,p] of owners)dict.set(name('P'),p);}
}
