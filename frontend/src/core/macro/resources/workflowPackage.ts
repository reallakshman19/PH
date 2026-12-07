import JSZip from 'jszip';
import {inspectZipArchive} from '@/core/admission/zip/zipInventory';
import {computeZipCrc32} from '@/core/admission/zip/zipCrc32';
import {FileAdapter} from '@/adapters/file/FileAdapter';
import {PdfEditAdapter} from '@/adapters/pdf-edit/PdfEditAdapter';
import {DEFAULT_MACRO_RESOURCE_LIMITS as limits,parseMacroRecipeJson} from '../resourceBudget';
import type {MacroRecipe} from '../types';
import {describeWorkflowInputs,type WorkflowInputKind} from './resourceInputs';
import {resolveWorkflowResources} from './workflowAssets';
import {detectWorkflowImageMime} from './imageSource';

interface Member {ref:string;kind:WorkflowInputKind;name:string;sha256:string;path:string}
interface Manifest {version:1;members:Member[]}
export interface WorkflowPackageInput {name:string;bytes:Uint8Array;pageCount:number}
const encode=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value,null,2));
const decode=(bytes:Uint8Array)=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
const maxArchive=limits.maxDonorBytes+limits.maxRecipeJsonBytes+2*1024*1024;
/** Store-only portable ZIP: bounded memory, no decompression amplification.
 * Recipe references stay unchanged; binary members are deduplicated by digest. */
export async function exportWorkflowPackage(recipe:MacroRecipe,explicit:Record<string,Uint8Array>={}){
  const resolved=await resolveWorkflowResources(recipe,explicit,undefined,true);
  const warnings=[...resolved.warnings];
  const entries:Record<string,Uint8Array>=Object.create(null);
  const members:Member[]=[];
  let total=0;
  const recipeText=JSON.stringify(recipe);
  parseMacroRecipeJson(recipeText);
  entries['workflow.json']=new TextEncoder().encode(recipeText);
  for(const input of describeWorkflowInputs(recipe,true)){
    const bytes=resolved.files[input.id];
    if(!bytes){warnings.push(input.name+': not included; bind at runtime.');continue;}
    if(members.length>=limits.maxDonorFiles){warnings.push(input.name+': archive resource limit reached; bind at runtime.');continue;}
    const sha256=await FileAdapter.hashBytes(bytes);
    const path='assets/'+sha256.replace(/^sha256:/,'')+'.bin';
    if(!entries[path]){
      if(total+bytes.byteLength>limits.maxDonorBytes){warnings.push(input.name+': archive size limit reached; bind at runtime.');continue;}
      total+=bytes.byteLength;entries[path]=bytes;
    }
    members.push({ref:input.id,kind:input.kind,name:input.name,sha256,path});
  }
  entries['manifest.json']=encode({version:1,members} satisfies Manifest);
  const archive=new JSZip();
  for(const [name,bytes] of Object.entries(entries)){
    // TextEncoder, workers and browser file sources can supply typed arrays
    // from a different realm. JSZip uses instanceof for binary detection.
    const local=bytes instanceof Uint8Array?bytes:Uint8Array.from(bytes);
    archive.file(name,local,{binary:true,createFolders:false,compression:'STORE'});
  }
  return {bytes:await archive.generateAsync({type:'uint8array',compression:'STORE'}),warnings};
}
export async function importWorkflowPackage(bytes:Uint8Array){
  if(bytes.byteLength>maxArchive)throw Error('Workflow ZIP exceeds available import budget.');
  let total=0,count=0;
  const seen=new Set<string>();
  const inventory=inspectZipArchive(bytes);
  if(inventory.outcome!=='ADMITTED')throw Error('Invalid workflow ZIP: '+inventory.diagnostics.map(item=>item.message).join('; '));
  const entries:Record<string,Uint8Array>=Object.create(null);
  for(const file of inventory.entries){
    const name=file.decodedFilename;
    if(file.directory|| (name!=='workflow.json'&&name!=='manifest.json'&&!/^assets\/[a-f0-9]{64}\.bin$/.test(name)))continue;
    if(seen.has(name))throw Error('Duplicate workflow ZIP member: '+name);
    seen.add(name);
    if(file.compressionMethod!==0||file.compressedSize!==file.uncompressedSize||!file.compressedDataRange)throw Error('Only store-only workflow ZIP files are supported.');
    total+=file.uncompressedSize;count++;
    if(total>maxArchive||count>limits.maxDonorFiles+2)throw Error('Workflow ZIP exceeds import budget.');
    if(name.endsWith('.json')&&file.uncompressedSize>limits.maxRecipeJsonBytes)throw Error('Workflow ZIP JSON is too large.');
    const data=bytes.subarray(file.compressedDataRange.start,file.compressedDataRange.end);
    if(data.byteLength!==file.uncompressedSize||computeZipCrc32(data)!==file.crc32)throw Error('Workflow ZIP member is damaged: '+name);
    entries[name]=data;
  }
  if(!entries['workflow.json']||!entries['manifest.json'])throw Error('Workflow ZIP is missing its recipe or manifest.');
  const recipe=parseMacroRecipeJson(decode(entries['workflow.json']));
  if(typeof recipe.id!=='string'||typeof recipe.name!=='string'||!Array.isArray(recipe.steps)||!recipe.steps.every(step=>step&&typeof step.op==='string'))throw Error('Invalid workflow recipe structure.');
  const manifest=JSON.parse(decode(entries['manifest.json'])) as Manifest;
  if(manifest.version!==1||!Array.isArray(manifest.members)||manifest.members.length>limits.maxDonorFiles)throw Error('Unsupported workflow package manifest.');
  const inputMap=new Map(describeWorkflowInputs(recipe,true).map(input=>[input.id,input]));
  const files:Record<string,WorkflowPackageInput>=Object.create(null),warnings:string[]=[];
  for(const member of manifest.members){
    if(!member||typeof member.ref!=='string'||typeof member.name!=='string'||typeof member.sha256!=='string'||!/^sha256:[a-f0-9]{64}$/i.test(member.sha256))continue;
    const expected=inputMap.get(member.ref);
    if(!expected||expected.kind!==member.kind||files[member.ref])continue;
    const path='assets/'+member.sha256.slice(7)+'.bin';
    const data=entries[path];
    if(member.path!==path||!data||await FileAdapter.hashBytes(data)!==member.sha256){warnings.push(expected.name+': missing or changed binary; rebind.');continue;}
    try{
      let pageCount=0;
      if(expected.kind==='pdf')pageCount=await PdfEditAdapter.countPages(data);
      if(expected.kind==='image'&&!detectWorkflowImageMime(data))throw Error('Not a supported image.');
      files[member.ref]={name:member.name,bytes:data,pageCount};
    }catch(error){warnings.push(expected.name+': '+String(error));}
  }
  for(const input of inputMap.values())if(!files[input.id])warnings.push(input.name+': no usable bundled file.');
  return {recipe,files,warnings};
}
