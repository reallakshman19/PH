import type {WriterElementV2} from '@/core/writer-v2/types';
import type {WriterAssetRecordV2} from '@/core/writer-v2/persistence/indexedDbWriterStore';

type NodeRecord=Record<string,unknown>;
/** Traverse only serialized Lexical nodes, including nested table/cell content.
 * Inline-image src is either a literal data URL or a known asset identifier. */
function visitImageNodes(json:string|undefined,visit:(node:NodeRecord)=>void):string|undefined{
  if(!json)return json;
  const state=JSON.parse(json) as {root?:unknown};
  const pending:unknown[]=[state.root];
  while(pending.length){
    const value=pending.pop();
    if(!value||typeof value!=='object'||Array.isArray(value))continue;
    const node=value as NodeRecord;
    if(node.type==='inline-image')visit(node);
    if(Array.isArray(node.children))for(const child of node.children)pending.push(child);
  }
  return JSON.stringify(state);
}
export function workflowElementAssetIds(element:WriterElementV2,assets:readonly WriterAssetRecordV2[]=[]):string[]{
  const ids=new Set([...(element.assetIds??[]),...(element.imageAssetId?[element.imageAssetId]:[])]);
  const known=new Set(assets.map(asset=>asset.id));
  // Malformed editor state must not prevent unrelated page ownership remapping.
  try{visitImageNodes(element.editorStateJson,node=>{if(typeof node.src==='string'&&known.has(node.src))ids.add(node.src);});}catch{/* original editor state retained */}
  return [...ids];
}
export function rebindWorkflowElementAssets(element:WriterElementV2,sourceAssets:readonly WriterAssetRecordV2[],mapping:ReadonlyMap<string,string>):WriterElementV2{
  const sourceById=new Map(sourceAssets.map(asset=>[asset.id,asset]));
  const ids=workflowElementAssetIds(element,sourceAssets);
  const mapped=ids.map(id=>{const next=mapping.get(id);if(!next)throw Error('Missing Writer asset '+id);return next;});
  // A live Lexical image expects a renderable URL. Resolve identifier-backed
  // images to their exact stored data URL; export matches that same record.
  const editorStateJson=visitImageNodes(element.editorStateJson,node=>{
    if(typeof node.src!=='string')return;
    const asset=sourceById.get(node.src);
    if(asset){if(!mapping.has(asset.id))throw Error('Missing inline Writer asset '+asset.id);node.src=asset.dataUrl;}
  });
  return {...element,editorStateJson,assetIds:mapped.length?mapped:element.assetIds,imageAssetId:element.imageAssetId?mapping.get(element.imageAssetId):undefined};
}
