import type {CadPathEdit} from '../cad-geometry/cadProjectCodec';
import {cadPathSha256} from '../cad-geometry/cadProjectCodec';
import type {CadEditTransaction} from '../cad-modeling/cadProjectEditsStore';
import type {CadEditIntent} from '../engineering-canvas/cadEditBackend';
import {materializeNativePath,copyNativeGeometry,nativePathId} from '../engineering-canvas/nativePaths';
import {transformNativePath,composePathTransform} from '../engineering-canvas/pathTransforms';
import {pathSegments,type PathSegment} from '../engineering-canvas/curveIntersections';
import {joinNativePolylines} from '../engineering-canvas/pathConstruction';
import type {EditDocument,EngineeringCommand} from './editing';
import type {Route} from './contracts';
import {routeToNativePath} from './canvasProjection';
import {buildRouteGraph} from './routeGraph';
import {sourceOfEngineeringRoute} from './rasterAttribution';
import {pointAt,dist,curveLength,sliceSourceIntervals,projectCurveSubInterval} from './geometry';
import {reshapeEndpoints} from './editingGeometry';
import {IDENTITY_MATRIX,multiplyAffineMatrices} from '../cad-geometry/matrix';
import type {AffineMatrix2D,Point2D} from '../cad-geometry/types';
import type {RouteAttributes} from './topology';

export interface UnifiedCadData {
  /** Native authored objects and source-path edits, with original CAD style/content. */
  cadEdits?:Readonly<Record<string,CadPathEdit>>;
  /** CAD join groups do not collapse engineering identities or quantity rows. */
  cadGroups?:Readonly<Record<string,readonly string[]>>;
  hiddenRoutes?:readonly string[];
}
function routesOf(doc:EditDocument):Route[]{
  const routes=new Map(doc.base.routes.map(r=>[r.id,r]));
  for(const r of Object.values(doc.overlay.replacements))routes.set(r.id,r);
  for(const id of doc.overlay.removed)routes.delete(id);
  return [...routes.values()];
}
const cache=new WeakMap<EditDocument,{edits:readonly CadPathEdit[];bindings:ReadonlyMap<string,readonly string[]>}>();
function equivalent(a:PathSegment,b:PathSegment,tol=1e-6):boolean{
  return [0,.25,.5,.75,1].every(t=>dist(pointAt(a,t),pointAt(b,t))<=tol)||
    [0,.25,.5,.75,1].every(t=>dist(pointAt(a,t),pointAt(b,1-t))<=tol);
}
/** Virtual CAD entries are a projection of engineering routes, never written into
 * the legacy CAD file format. The V2 editor uses these IDs as local selection tokens. */
export function projectUnifiedCad(doc:EditDocument){
  const saved=cache.get(doc);if(saved)return saved;
  const routes=routesOf(doc),byId=new Map(routes.map(r=>[r.id,r])),bindings=new Map<string,readonly string[]>(),grouped=new Set<string>();
  const edits:CadPathEdit[]=Object.values(doc.cadEdits??{}),page=doc.base.acquired.input.region.pageNumber,hidden=new Set(doc.hiddenRoutes??[]);
  let order=edits.reduce((n,e)=>Math.max(n,(e.nativeOrder??-1)+1),0);
  const entry=(id:string,native:NonNullable<CadPathEdit['native']>,ids:readonly string[])=>{
    edits.push({pageNumber:page,pathId:id,pathSha256:'v3-local:'+id,x:0,y:0,hidden:ids.every(k=>hidden.has(k)),native,nativeOrder:order++});
    bindings.set(id,ids);
  };
  for(const [id,ids] of Object.entries(doc.cadGroups??{})){
    if(ids.length<2||ids.some(k=>!byId.has(k)||grouped.has(k))||new Set(ids.map(k=>hidden.has(k))).size>1)continue;
    try{
      let native=copyNativeGeometry(routeToNativePath(byId.get(ids[0])!));
      for(const k of ids.slice(1))native=joinNativePolylines(native,copyNativeGeometry(routeToNativePath(byId.get(k)!)));
      const remaining=new Set(ids),ordered:string[]=[];
      for(const s of pathSegments(native)){
        const k=[...remaining].find(k=>equivalent(s,byId.get(k)!.curve));
        if(k){ordered.push(k);remaining.delete(k);}
      }
      if(remaining.size||ordered.length!==ids.length)continue;
      entry(id,native,ordered);ids.forEach(k=>grouped.add(k));
    }catch{/* Engineering edits can separate a joined group; expose its individual routes. */}
  }
  for(const r of routes)if(!grouped.has(r.id))entry(r.id,copyNativeGeometry(routeToNativePath(r)),[r.id]);
  const result={edits,bindings};cache.set(doc,result);return result;
}
function world(edit:CadPathEdit){
  if(!edit.native)return [];
  let path=materializeNativePath(edit.pathId,edit.native);
  if(edit.transform)path=transformNativePath(path,edit.transform);
  if(edit.x||edit.y)path=transformNativePath(path,[1,0,0,1,edit.x,edit.y]);
  return pathSegments(path);
}
function same(a?:CadPathEdit,b?:CadPathEdit){return a===b||JSON.stringify(a)===JSON.stringify(b);}
/** Apply existing native CAD command batches to a single immutable V3 document.
 * A native drawing remains a native entity until explicitly converted to a route.
 * Route edits change the engineering geometry itself, not a separately copied CAD path. */
export function applyUnifiedCad(doc:EditDocument,commands:CadEditTransaction,intent?:CadEditIntent):EditDocument{
  const projected=projectUnifiedCad(doc),current=new Map(projected.edits.map(e=>[e.pathId,e]));
  const changes=commands.filter(c=>!same(c.before,c.after));if(!changes.length)return doc;
  for(const c of changes)if(!same(current.get(c.id),c.before))throw Error('CAD selection changed; repeat the edit.');
  const routes=routesOf(doc),byId=new Map(routes.map(r=>[r.id,r]));
  const replacements={...doc.overlay.replacements},removed=new Set(doc.overlay.removed),retiredRoutes=[...(doc.overlay.retiredRoutes??[])],attributes={...doc.overlay.attributes},lengths={...doc.overlay.lengths};
  const cadEdits={...doc.cadEdits},cadGroups={...doc.cadGroups},hidden=new Set(doc.hiddenRoutes??[]);
  const attrs=(id:string)=>({...doc.options.topology?.attributes?.[id],...attributes[id]});
  const written=(id:string)=>Object.hasOwn(lengths,id)?lengths[id]:doc.options.spatial?.routeLengthsMm?.[id];
  const put=(r:Route)=>{replacements[r.id]=r;removed.delete(r.id);};
  const retire=(hit:Route|undefined)=>{
    if(!hit||(!hit.sourceIds.length&&!hit.sourceIntervals?.length))return;
    if(!retiredRoutes.some(r=>r.id===hit.id))retiredRoutes.push(hit);
  };
  const remove=(id:string)=>{
    removed.add(id);hidden.delete(id);
    retire(byId.get(id)??doc.base.routes.find(r=>r.id===id));
  };
  const affected=new Set<string>(),targets=new Map<string,Point2D>();
  const graph=buildRouteGraph(routes,doc.options.topology?.tolerancePt??doc.base.profile.tolerancePt);
  const edges=new Map(graph.edges.map(e=>[e.routeId,e]));
  const sourceIds=(intent?.sources??[]).flatMap(id=>projected.bindings.get(id)??[]);
  const allEngineering=Boolean(intent?.sources.length)&&intent!.sources.every(id=>projected.bindings.has(id));
  const sharedAttributes=():RouteAttributes=>{
    if(!sourceIds.length)return {};
    const a=attrs(sourceIds[0]);
    return Object.fromEntries(Object.entries(a).filter(([k,v])=>k!=='physicalId'&&sourceIds.every(id=>attrs(id)[k as keyof RouteAttributes]===v))) as RouteAttributes;
  };
  // Joining pure engineering polylines groups the original routes; their engineering IDs,
  // dimensions and properties are not flattened or silently merged.
  if(intent?.kind==='join'&&allEngineering){
    const joined=changes.find(c=>c.after?.native);
    if(joined?.after){
      const segments=world(joined.after),left=new Set(sourceIds),ordered:string[]=[];
      for(const s of segments){const id=[...left].find(k=>equivalent(s,byId.get(k)!.curve));if(id){ordered.push(id);left.delete(id);}}
      if(!left.size&&ordered.length===sourceIds.length){
        intent.sources.forEach(id=>delete cadGroups[id]);cadGroups[joined.id]=ordered;
        return {...doc,cadGroups};
      }
    }
  }
  for(const change of changes){
    const ids=projected.bindings.get(change.id),after=change.after;
    if(ids){
      delete cadGroups[change.id];ids.forEach(id=>affected.add(id));
      if(!after){ids.forEach(remove);continue;}
      const curves=world(after);
      if(!curves.length){ids.forEach(remove);if(after.native)cadEdits[change.id]=after;continue;}
      const ordered:string[]=[];
      const splitTotalLen=curves.reduce((sum,c)=>sum+Math.max(1e-9,curveLength(c)),0);
      let splitAcc=0;
      curves.forEach((curve,i)=>{
        const old=byId.get(ids[i]??''),id=old?.id??JSON.stringify(['cad-part',change.id,i]);
        const prior=old??byId.get(ids[0])!;
        const segLen=Math.max(1e-9,curveLength(curve));
        const t0=splitTotalLen>0?splitAcc/splitTotalLen:0;
        const t1=splitTotalLen>0?(splitAcc+segLen)/splitTotalLen:1;
        splitAcc+=segLen;
        let sourceIntervals=curves.length>ids.length
          ?(prior.sourceIntervals?.length?sliceSourceIntervals(prior.sourceIntervals,t0,t1):undefined)
          :old?.sourceIntervals;
        if(curves.length===1&&ids.length===1&&old&&Math.abs(curveLength(old.curve)-curveLength(curve))>1e-6){
          const sub=projectCurveSubInterval(old.curve,curve,doc.options.topology?.tolerancePt??doc.base.profile.tolerancePt);
          if(sub&&(sub[0]>1e-6||sub[1]<1-1e-6)){
            // A cut is precise only for a native route with one source segment.
            // Keep the whole lineage on compound trims to avoid claiming fabricated tails.
            if(old.sourceIntervals?.length===1&&sourceOfEngineeringRoute(old)==='native'){
              sourceIntervals=sliceSourceIntervals(old.sourceIntervals,sub[0],sub[1]);
              if(sub[0]>1e-6){
                const tailLo=sliceSourceIntervals(old.sourceIntervals,0,sub[0]);
                if(tailLo?.length)retire({...old,id:`${old.id}#trim-lo`,sourceIntervals:tailLo});
              }
              if(sub[1]<1-1e-6){
                const tailHi=sliceSourceIntervals(old.sourceIntervals,sub[1],1);
                if(tailHi?.length)retire({...old,id:`${old.id}#trim-hi`,sourceIntervals:tailHi});
              }
            }
          }
        }
        // Preserve physical data for unchanged rigid moves. A changed length or split
        // requires a new written dimension; keep the previous attribute data recoverable.
        put({
          ...prior,
          id,
          curve,
          sourceIds:old?.sourceIds??prior.sourceIds,
          ...(sourceIntervals?.length?{sourceIntervals}:{sourceIntervals:undefined}),
          graphicalWidthPt:prior.graphicalWidthPt,
        });
        if(!old)attributes[id]={...attrs(prior.id),physicalId:undefined};
        if(intent?.kind==='split'||intent?.kind==='fillet'||intent?.kind==='chamfer'||!old||Math.abs(curveLength(prior.curve)-curveLength(curve))>1e-6)lengths[id]=undefined;
        if(intent?.kind==='split')attributes[id]={...attrs(id),physicalId:undefined};
        if(after.hidden)hidden.add(id);else hidden.delete(id);
        ordered.push(id);
        if(old&&!intent&&curves.length===ids.length){
          const e=edges.get(id);if(e){
            const a=pointAt(curve,0),b=pointAt(curve,1);
            if(dist(pointAt(old.curve,0),a)>1e-8)targets.set(e.start,a);
            if(dist(pointAt(old.curve,1),b)>1e-8)targets.set(e.end,b);
          }
        }
      });
      ids.slice(curves.length).forEach(remove);
      if(ordered.length>1)cadGroups[change.id]=ordered;
      continue;
    }
    // New outputs of native engineering operations become engineering entities.
    if(after?.native&&allEngineering&&intent&&intent.kind!=='join'&&!after.native.content){
      const curves=world(after),ordered:string[]=[];
      const prior=byId.get(sourceIds[0]);
      if(prior&&curves.length){
        curves.forEach((curve,i)=>{
          const id=i===0?change.id:JSON.stringify(['cad-part',change.id,i]);
          put({...prior,id,curve,sourceIds:[],sourceIntervals:undefined,acquisitionSource:'authored',componentHint:undefined,graphicalEndWidthsPt:undefined});
          attributes[id]=sharedAttributes();
          lengths[id]=(intent.kind==='copy'||intent.kind==='offset'&&prior.curve.kind==='line')?written(prior.id):undefined;
          ordered.push(id);
        });
        if(ordered.length>1)cadGroups[change.id]=ordered;
        continue;
      }
    }
    if(after)cadEdits[change.id]=after;else delete cadEdits[change.id];
  }
  // Native endpoint moves and V3 route edits share the same connected-node semantics.
  for(const edge of graph.edges){
    if(affected.has(edge.routeId))continue;
    const a=targets.get(edge.start),b=targets.get(edge.end),r=byId.get(edge.routeId);
    if(r&&(a||b))put({...r,curve:reshapeEndpoints(r.curve,a??pointAt(r.curve,0),b??pointAt(r.curve,1))});
  }
  return {...doc,cadEdits,cadGroups,hiddenRoutes:[...hidden],overlay:{...doc.overlay,replacements,removed:[...removed],...(retiredRoutes.length?{retiredRoutes}:{}),attributes,lengths}};
}

/** Transforms a native CAD edit (including native content frames) around an optional world pivot. */
export function transformNativeEdit(
  edit:CadPathEdit,
  options:{delta?:Point2D;pivot?:Point2D;degrees?:number;factor?:number;mirror?:'x'|'y'},
):CadPathEdit{
  const pivot=options.pivot??{x:0,y:0};
  const hasLinear=
    (options.degrees!==undefined&&Number.isFinite(options.degrees)&&options.degrees!==0)||
    (options.factor!==undefined&&Number.isFinite(options.factor)&&options.factor>0&&options.factor!==1)||
    Boolean(options.mirror);
  if(!hasLinear){
    const dx=options.delta&&Number.isFinite(options.delta.x)?options.delta.x:0;
    const dy=options.delta&&Number.isFinite(options.delta.y)?options.delta.y:0;
    return {...edit,x:edit.x+dx,y:edit.y+dy};
  }
  let m:AffineMatrix2D=multiplyAffineMatrices(edit.transform??IDENTITY_MATRIX,[1,0,0,1,edit.x,edit.y]);
  if(options.degrees!==undefined&&Number.isFinite(options.degrees))m=composePathTransform(m,pivot,{type:'rotate',degrees:options.degrees});
  if(options.factor!==undefined&&Number.isFinite(options.factor)&&options.factor>0)m=composePathTransform(m,pivot,{type:'scale',factor:options.factor});
  if(options.mirror)m=composePathTransform(m,pivot,{type:'mirror',axis:options.mirror});
  const dx=options.delta&&Number.isFinite(options.delta.x)?options.delta.x:0;
  const dy=options.delta&&Number.isFinite(options.delta.y)?options.delta.y:0;
  return {...edit,transform:m,x:dx,y:dy};
}

/** Builds an atomic mixed batch command transforming selected engineering routes and native CAD objects. */
export function buildMixedTransformCommand(
  doc:EditDocument,
  routeIds:readonly string[],
  nativeIds:readonly string[],
  options:{delta?:Point2D;pivot?:Point2D;degrees?:number;factor?:number;mirror?:'x'|'y';connected?:boolean},
):EngineeringCommand|null{
  const commands:EngineeringCommand[]=[];
  if(routeIds.length){
    commands.push({type:'transform',routeIds,...options});
  }
  if(nativeIds.length){
    const byId=new Map(projectUnifiedCad(doc).edits.map(e=>[e.pathId,e]));
    const tx:CadEditTransaction[number][]=[];
    for(const id of nativeIds){
      const before=byId.get(id);
      if(!before||before.hidden)continue;
      tx.push({id,before,after:transformNativeEdit(before,options)});
    }
    if(tx.length)commands.push({type:'native-transaction',commands:tx});
  }
  if(!commands.length)return null;
  return commands.length===1?commands[0]:{type:'batch',commands};
}

/** Builds an atomic mixed batch command deleting selected engineering routes and native CAD objects. */
export function buildMixedDeleteCommand(
  doc:EditDocument,
  routeIds:readonly string[],
  nativeIds:readonly string[],
):EngineeringCommand|null{
  const commands:EngineeringCommand[]=[];
  if(routeIds.length)commands.push({type:'delete',routeIds});
  if(nativeIds.length){
    const byId=new Map(projectUnifiedCad(doc).edits.map(e=>[e.pathId,e]));
    const tx:CadEditTransaction[number][]=[];
    for(const id of nativeIds){
      const before=byId.get(id);
      if(!before||before.hidden)continue;
      if(before.native&&(before.pathId.startsWith('cad-local-path-')||before.native.content)){
        tx.push({id,before});
      }else{
        tx.push({id,before,after:{...before,hidden:true}});
      }
    }
    if(tx.length)commands.push({type:'native-transaction',commands:tx});
  }
  if(!commands.length)return null;
  return commands.length===1?commands[0]:{type:'batch',commands};
}

/** Builds an atomic mixed batch command duplicating selected engineering routes and native CAD objects. */
export async function buildMixedCopyCommand(
  doc:EditDocument,
  routeIds:readonly string[],
  nativeIds:readonly string[],
  delta:Point2D,
):Promise<EngineeringCommand|null>{
  const commands:EngineeringCommand[]=[];
  if(routeIds.length)commands.push({type:'copy',routeIds,delta});
  if(nativeIds.length){
    const page=doc.base.acquired.input.region.pageNumber;
    const existing=projectUnifiedCad(doc).edits;
    const byId=new Map(existing.map(e=>[e.pathId,e]));
    let order=existing.reduce((n,e)=>Math.max(n,(e.nativeOrder??-1)+1),0);
    const tx:CadEditTransaction[number][]=[];
    for(const id of nativeIds){
      const before=byId.get(id);
      if(!before||before.hidden||!before.native)continue;
      const copyId=nativePathId(page);
      const canonical=materializeNativePath(copyId,before.native);
      const sha=await cadPathSha256(canonical);
      const next:CadPathEdit={
        pageNumber:page,
        pathId:copyId,
        pathSha256:sha,
        x:before.x+delta.x,
        y:before.y+delta.y,
        ...(before.transform?{transform:[...before.transform] as AffineMatrix2D}:{}),
        hidden:false,
        native:structuredClone(before.native),
        nativeOrder:order++,
      };
      tx.push({id:copyId,after:next});
    }
    if(tx.length)commands.push({type:'native-transaction',commands:tx});
  }
  if(!commands.length)return null;
  return commands.length===1?commands[0]:{type:'batch',commands};
}
