type Lib=typeof import('pdf-lib');
type Doc=import('pdf-lib').PDFDocument;
type Dict=import('pdf-lib').PDFDict;
type Ref=import('pdf-lib').PDFRef;
type Stream=import('pdf-lib').PDFRawStream;
const outerProgram='q /Opacity gs /StampGroup Do Q\n';
const groupProgram='q /Artwork Do Q\n';
const marker='PDFHubStampOpacityGroup';
const near=(a:number,b:number)=>Math.abs(a-b)<1e-6;

/** Preserve an imported vector or image stamp as an isolated transparency
 * group. Apply one absolute whole-artwork opacity, not an RGB replacement
 * or an edit to the image. Reuse our prior group for subsequent changes. */
export function wrapImportedStampOpacity(doc:Doc,source:Dict,before:number,after:number,lib:Lib):Dict {
  if(!Number.isFinite(before)||!Number.isFinite(after)||after<0||after>1)throw Error('Invalid stamp opacity');
  const key=lib.PDFName.of;
  const ap=source.lookupMaybe(key('AP'),lib.PDFDict);
  if(!ap||!ap.has(key('N')))throw Error('Missing stamp appearance');
  const memo=new Map<Stream,Ref>();
  function wrap(raw:import('pdf-lib').PDFObject):Ref {
  const normal=doc.context.lookup(raw);
  if(!(normal instanceof lib.PDFRawStream)||normal.dict.lookupMaybe(key('Subtype'),lib.PDFName)?.decodeText()!=='Form')throw Error('Missing normal stamp form');
  const cached=memo.get(normal);if(cached)return cached;
  const numbers=(dict:Dict,name:string,count:number)=>{
    const arr=dict.lookupMaybe(key(name),lib.PDFArray);
    if(!arr||arr.size()!==count)return null;
    const values=arr.asArray().map(v=>doc.context.lookup(v,lib.PDFNumber).asNumber());
    return values.every(Number.isFinite)?values:null;
  };
  const program=(stream:Stream)=>new TextDecoder().decode(lib.decodePDFRawStream(stream).decode());
  const oldGroup=normal.dict.get(key(marker));
  let groupRef:Ref,bounds:number[];
  if(oldGroup){
    // Validate the wrapper program and resource graph, not just a private
    // marker. An external editor may have altered the original /AP.
    const resources=normal.dict.lookupMaybe(key('Resources'),lib.PDFDict);
    const objects=resources?.lookupMaybe(key('XObject'),lib.PDFDict);
    const states=resources?.lookupMaybe(key('ExtGState'),lib.PDFDict);
    const gs=states?.lookupMaybe(key('Opacity'),lib.PDFDict);
    const group=doc.context.lookup(oldGroup);
    const childObjects=group instanceof lib.PDFRawStream
      ? group.dict.lookupMaybe(key('Resources'),lib.PDFDict)?.lookupMaybe(key('XObject'),lib.PDFDict):undefined;
    const transparency=group instanceof lib.PDFRawStream?group.dict.lookupMaybe(key('Group'),lib.PDFDict):undefined;
    const ca=gs?.lookupMaybe(key('ca'),lib.PDFNumber)?.asNumber();
    const CA=gs?.lookupMaybe(key('CA'),lib.PDFNumber)?.asNumber();
    const bbox=numbers(normal.dict,'BBox',4),matrix=numbers(normal.dict,'Matrix',6)??[1,0,0,1,0,0];
    if(!(oldGroup instanceof lib.PDFRef)||!(group instanceof lib.PDFRawStream)||program(normal)!==outerProgram
      ||program(group)!==groupProgram||objects?.get(key('StampGroup'))?.toString()!==oldGroup.toString()
      ||resources?.keys().length!==2||objects.keys().length!==1||states?.keys().length!==1
      ||!gs||gs.keys().some(k=>!['Type','ca','CA'].includes(k.decodeText()))
      ||ca===undefined||CA===undefined||!near(ca,before)||!near(CA,before)
      ||transparency?.lookupMaybe(key('S'),lib.PDFName)?.decodeText()!=='Transparency'
      ||transparency.lookupMaybe(key('I'),lib.PDFBool)?.asBoolean()!==true
      ||childObjects?.keys().length!==1||!childObjects.get(key('Artwork'))
      ||!bbox||JSON.stringify(numbers(group.dict,'BBox',4))!==JSON.stringify(bbox)
      ||!matrix.every((v,i)=>near(v,[1,0,0,1,0,0][i])))throw Error('Modified stamp opacity wrapper');
    groupRef=oldGroup;bounds=bbox;
  }else{
    // An arbitrary partially opaque original may already include internal
    // alpha. Do not multiply an unknown opacity a second time.
    if(!near(before,1))throw Error('Existing partial stamp opacity needs explicit graphics-state mapping');
    const bbox=numbers(normal.dict,'BBox',4),matrix=numbers(normal.dict,'Matrix',6)??[1,0,0,1,0,0];
    if(!bbox)throw Error('Invalid stamp form bounds');
    const [a,b,c,d,e,f]=matrix;
    const points=[[bbox[0],bbox[1]],[bbox[0],bbox[3]],[bbox[2],bbox[1]],[bbox[2],bbox[3]]].map(([x,y])=>[a*x+c*y+e,b*x+d*y+f]);
    bounds=[Math.min(...points.map(p=>p[0])),Math.min(...points.map(p=>p[1])),Math.max(...points.map(p=>p[0])),Math.max(...points.map(p=>p[1]))];
    if(!(bounds[2]>bounds[0]&&bounds[3]>bounds[1]))throw Error('Degenerate stamp bounds');
    const original=raw instanceof lib.PDFRef?raw:doc.context.register(normal);
    groupRef=doc.context.register(doc.context.flateStream(groupProgram,{
      Type:'XObject',Subtype:'Form',BBox:bounds,Group:{S:'Transparency',I:true,K:false},
      Resources:{XObject:{Artwork:original}},
    }));
  }
  const gs=doc.context.register(doc.context.obj({Type:'ExtGState',ca:after,CA:after}));
  const form=doc.context.register(doc.context.flateStream(outerProgram,{
    Type:'XObject',Subtype:'Form',BBox:bounds,Resources:{XObject:{StampGroup:groupRef},ExtGState:{Opacity:gs}},[marker]:groupRef,
  }));
  memo.set(normal,form);return form;
  }
  const result=ap.clone();
  for(const state of ['N','R','D']){
    const raw=ap.get(key(state));if(!raw)continue;
    const value=doc.context.lookup(raw);
    if(value instanceof lib.PDFDict){
      const states=value.clone();
      for(const name of value.keys())states.set(name,wrap(value.get(name)!));
      result.set(key(state),states);
    }else result.set(key(state),wrap(raw));
  }
  return result;
}
