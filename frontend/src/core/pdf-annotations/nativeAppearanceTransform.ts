import { existingTextBytesToLatin1, lexExistingTextContentStream, type ExistingTextContentToken } from '../existing-text/contentStreamScanner';
type Lib=typeof import('pdf-lib');
type PDFDocument=import('pdf-lib').PDFDocument;
type PDFDict=import('pdf-lib').PDFDict;
type PDFRawStream=import('pdf-lib').PDFRawStream;
type PDFObject=import('pdf-lib').PDFObject;
type RGB=readonly [number,number,number];
type Change<T>={before:T;after:T};
export interface NativePaintChanges {
  stroke?:Change<RGB>; fill?:Change<RGB>; width?:Change<number>; dash?:Change<readonly number[]>; opacity?:Change<number>;
}
type Role=keyof NativePaintChanges;
type DeviceSpace='DeviceGray'|'DeviceRGB'|'DeviceCMYK';
const device=(name:string):DeviceSpace|undefined=>['DeviceGray','DeviceRGB','DeviceCMYK'].includes(name)?name as DeviceSpace:undefined;
const components=(space:DeviceSpace,value:RGB):number[]|undefined=>space==='DeviceRGB'?[...value]:space==='DeviceCMYK'?[1-value[0],1-value[1],1-value[2],0]:near(value[0],value[1])&&near(value[1],value[2])?[value[0]]:undefined;
const near=(a:number,b:number)=>Math.abs(a-b)<0.002;
const equal=(a:readonly number[],b:readonly number[])=>a.length===b.length&&a.every((v,i)=>near(v,b[i]));
const f=(n:number)=>String(Number(n.toFixed(6)));
export function nativeHexColor(value:unknown):RGB|undefined {
  if(typeof value!=='string'||!/^#[0-9a-f]{6}$/i.test(value))return;
  return [1,3,5].map(i=>parseInt(value.slice(i,i+2),16)/255) as unknown as RGB;
}
interface Instruction { operator:ExistingTextContentToken; operands:ExistingTextContentToken[]; inText:boolean }
function instructions(bytes:Uint8Array):{source:string;ops:Instruction[]} {
  const source=existingTextBytesToLatin1(bytes);
  const result=lexExistingTextContentStream(source);
  if(!result.complete)throw Error('Malformed appearance program');
  const ops:Instruction[]=[], stack:string[]=[];
  let operands:ExistingTextContentToken[]=[],inText=false,depth=0;
  for(const t of result.tokens){
    if(t.kind==='structural'){
      if(t.raw==='['||t.raw==='<<')stack.push(t.raw);
      else if(t.raw===']'||t.raw==='>>'){
        if(stack.pop()!==(t.raw===']'?'[':'<<'))throw Error('Unbalanced appearance operands');
      }else throw Error('Unsupported appearance operand');
    }
    if(t.kind!=='word'||stack.length||['true','false','null'].includes(t.raw)){operands.push(t);continue;}
    if(['BI','ID','EI'].includes(t.raw))throw Error('Inline image appearance retained');
    if(t.raw==='BT'){if(inText)throw Error('Nested text object');inText=true;}
    if(t.raw==='q')depth++;
    if(t.raw==='Q'&&--depth<0)throw Error('Unbalanced graphics state');
    ops.push({operator:t,operands,inText});
    operands=[];
    if(t.raw==='ET'){if(!inText)throw Error('Unbalanced text object');inText=false;}
  }
  if(depth||inText||stack.length||operands.length)throw Error('Incomplete appearance program');
  return {source,ops};
}
function rgb(op:string,nums:number[]):RGB|undefined {
  if((op==='RG'||op==='rg')&&nums.length===3)return nums as unknown as RGB;
  if((op==='G'||op==='g')&&nums.length===1)return [nums[0],nums[0],nums[0]];
  if((op==='K'||op==='k')&&nums.length===4)return [0,1,2].map(i=>1-Math.min(1,nums[i]+nums[3])) as unknown as RGB;
}
function numeric(tokens:ExistingTextContentToken[]):number[]|undefined {
  return tokens.every(t=>t.kind==='number'&&Number.isFinite(t.numberValue))?tokens.map(t=>t.numberValue!):undefined;
}
export interface NativePaintTransformResult { appearance:PDFDict; changed:ReadonlySet<Role> }
/**
 * Source-value-matched vector paint edit. Preserve all unrelated operators and
 * text bytes, never edit images or shared resource dictionaries in place.
 * Each reachable normal-state Form is copied at most once. Only explicit
 * matching paint setters are replaced; inherited/pattern paint is not guessed.
 */
export function transformNativeAppearance(doc:PDFDocument,source:PDFDict,changes:NativePaintChanges,lib:Lib):NativePaintTransformResult {
  const changed=new Set<Role>(), memo=new Map<PDFRawStream,PDFObject>(), visiting=new Set<PDFRawStream>();
  const key=lib.PDFName.of;
  const ap=source.lookupMaybe(key('AP'),lib.PDFDict);
  if(!ap)throw Error('Missing native appearance');
  let bytesSeen=0;
  const form=(raw:PDFObject,depth:number):PDFObject=>{
    const stream=doc.context.lookup(raw);
    if(!(stream instanceof lib.PDFRawStream))throw Error('Unsupported appearance stream');
    if(stream.dict.lookupMaybe(key('Subtype'),lib.PDFName)?.decodeText()!=='Form')throw Error('Unsupported non-form appearance');
    const cached=memo.get(stream);if(cached)return cached;
    if(depth>32||visiting.has(stream))throw Error('Recursive appearance resources');
    visiting.add(stream);
    const decoded=lib.decodePDFRawStream(stream).decode();bytesSeen+=decoded.length;
    if(bytesSeen>64_000_000)throw Error('Appearance exceeds transformation memory budget');
    const {source:program,ops}=instructions(decoded);
    const resources=stream.dict.lookupMaybe(key('Resources'),lib.PDFDict);
    const nextResources=resources?.clone()??doc.context.obj({}) as PDFDict;
    const xObjects=resources?.lookupMaybe(key('XObject'),lib.PDFDict);
    const states=resources?.lookupMaybe(key('ExtGState'),lib.PDFDict);
    const nextObjects=xObjects?.clone(),nextStates=states?.clone();
    const colorSpaces=resources?.lookupMaybe(key('ColorSpace'),lib.PDFDict);
    // Named device aliases can be edited in their existing component space.
    // ICCBased, Indexed, Separation, DeviceN and Pattern resources are
    // deliberately preserved: their colour conversion is not a device RGB equation.
    const resolveSpace=(name:string):DeviceSpace|undefined=>{
      const direct=device(name);
      const raw=colorSpaces?.get(key(name));
      const resolved=raw?doc.context.lookup(raw):undefined;
      const alias=resolved instanceof lib.PDFName?resolved.decodeText():undefined;
      const space=direct??(alias?device(alias):undefined);
      if(space&&colorSpaces?.has(key(space==='DeviceRGB'?'DefaultRGB':space==='DeviceGray'?'DefaultGray':'DefaultCMYK')))return;
      return space;
    };
    type Spaces={stroke?:DeviceSpace;fill?:DeviceSpace};
    let spaces:Spaces={};
    const graphics:Spaces[]=[];
    const hasColorSpaceOps=ops.some(o=>['SC','SCN','sc','scn'].includes(o.operator.raw));
    const edits:{start:number;end:number;text:string}[]=[];
    let resourceChanged=false;
    // If a setter can flow from graphics into text, do not treat that form's
    // fill/stroke as a uniform annotation paint role. Rich text uses its own path.
    const hasText=ops.some(o=>o.operator.raw==='BT');
    for(const {operator,operands,inText} of ops){
      const op=operator.raw,nums=numeric(operands);
      const replace=(role:Role,text:string)=>{edits.push({start:operands[0]?.rawStart??operator.rawStart,end:operator.rawEnd,text});changed.add(role);};
      if(op==='q')graphics.push({...spaces});
      else if(op==='Q')spaces=graphics.pop()??{};
      else if((op==='CS'||op==='cs')&&operands.length===1&&operands[0].kind==='name'){
        spaces[op==='CS'?'stroke':'fill']=resolveSpace(operands[0].nameValue??operands[0].raw.slice(1));
      }
      if(!hasText&&!inText&&nums){
        const role=op===op.toUpperCase()?'stroke':'fill';
        const direct=op==='RG'||op==='rg'?'DeviceRGB':op==='G'||op==='g'?'DeviceGray':op==='K'||op==='k'?'DeviceCMYK':undefined;
        if(direct)spaces[role]=resolveSpace(direct);
        const indirect=['SC','SCN','sc','scn'].includes(op);
        const space=(direct||indirect)?spaces[role]:undefined;
        const value=space?rgb(space==='DeviceRGB'?'RG':space==='DeviceGray'?'G':'K',nums):undefined;
        const c=changes[role];
        if(value&&c&&equal(value,c.before)){
          // When component setters follow, preserve the active colour space;
          // otherwise a later unchanged sc/SC would consume the wrong arity.
          if(indirect||hasColorSpaceOps){
            const output=space&&components(space,c.after);
            if(output)replace(role,output.map(f).join(' ')+' '+op);
            else throw Error('Requested colour cannot be represented in the active device space');
          }else replace(role,c.after.map(f).join(' ')+(role==='stroke'?' RG':' rg'));
        }
        if(op==='w'&&nums.length===1&&changes.width&&near(nums[0],changes.width.before))replace('width',f(changes.width.after)+' w');
      }
      if(!hasText&&op==='d'&&changes.dash&&operands[0]?.raw==='['&&operands.at(-2)?.raw===']'&&operands.at(-1)?.kind==='number'){
        const dash=numeric(operands.slice(1,-2));
        if(dash&&equal(dash,changes.dash.before))replace('dash','['+changes.dash.after.map(f).join(' ')+'] '+operands.at(-1)!.raw+' d');
      }
      if(op==='Do'&&operands.length===1&&operands[0].kind==='name'){
        const name=key(operands[0].nameValue??operands[0].raw.slice(1)),child=xObjects?.get(name);
        if(!child)throw Error('Unresolved XObject');
        const object=doc.context.lookup(child);
        if(!(object instanceof lib.PDFStream))throw Error('Invalid XObject');
        if(object.dict.lookupMaybe(key('Subtype'),lib.PDFName)?.decodeText()==='Form'){
          const replacement=form(child,depth+1);
          if(replacement!==child){nextObjects!.set(name,replacement);resourceChanged=true;}
        }
      }
      if(op==='gs'&&changes.opacity&&operands.length===1&&operands[0].kind==='name'){
        const name=key(operands[0].nameValue??operands[0].raw.slice(1));
        const state=states?.lookupMaybe(name,lib.PDFDict);
        if(!state)throw Error('Unresolved graphics state');
        const clone=state.clone();
        let matched=false;
        for(const alpha of ['CA','ca']){
          const value=state.lookupMaybe(key(alpha),lib.PDFNumber)?.asNumber();
          if(value!==undefined&&near(value,changes.opacity.before)){
            clone.set(key(alpha),lib.PDFNumber.of(changes.opacity.after));matched=true;
          }
        }
        if(matched){nextStates!.set(name,clone);resourceChanged=true;changed.add('opacity');}
      }
    }
    let replacement=raw;
    if(edits.length||resourceChanged){
      // Linear assembly avoids quadratic copies for dense CAD appearance streams.
      const chunks:string[]=[];let cursor=0;
      for(const edit of edits){chunks.push(program.slice(cursor,edit.start),edit.text);cursor=edit.end;}
      chunks.push(program.slice(cursor));
      const out=chunks.join('');
      const rebuilt=doc.context.flateStream(Uint8Array.from(out,c=>c.charCodeAt(0)),{});
      for(const k of stream.dict.keys()){
        if(['Length','Filter','DecodeParms','Resources'].includes(k.decodeText())||k.decodeText().startsWith('PDFHub'))continue;
        const value=stream.dict.get(k);if(value)rebuilt.dict.set(k,value);
      }
      if(nextObjects)nextResources.set(key('XObject'),nextObjects);
      if(nextStates)nextResources.set(key('ExtGState'),nextStates);
      rebuilt.dict.set(key('Resources'),nextResources);
      replacement=doc.context.register(rebuilt);
    }
    visiting.delete(stream);memo.set(stream,replacement);return replacement;
  };
  const result=ap.clone();
  // Apply to every normal, rollover and down state rather than introducing
  // contradictory appearances when interacting with the annotation.
  for(const state of ['N','R','D']){
    const raw=ap.get(key(state));if(!raw)continue;
    const value=doc.context.lookup(raw);
    if(value instanceof lib.PDFDict){
      const states=value.clone();
      for(const name of value.keys())states.set(name,form(value.get(name)!,0));
      result.set(key(state),states);
    }else result.set(key(state),form(raw,0));
  }
  for(const role of Object.keys(changes) as Role[])if(!changed.has(role))throw Error('No explicit matching '+role+' paint in original appearance');
  return {appearance:result,changed};
}
