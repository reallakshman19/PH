import type {CadPathEdit} from '../cad-geometry/cadProjectCodec';
import type {CadEditTransaction} from '../cad-modeling/cadProjectEditsStore';
import type {CadEditIntent} from '../engineering-canvas/cadEditBackend';
import {materializeNativePath,copyNativeGeometry} from '../engineering-canvas/nativePaths';
import {transformNativePath} from '../engineering-canvas/pathTransforms';
import {pathSegments,type PathSegment} from '../engineering-canvas/curveIntersections';
import {joinNativePolylines} from '../engineering-canvas/pathConstruction';
import type {EditDocument} from './editing';
import type {Route} from './contracts';
import {routeToNativePath} from './canvasProjection';
import {buildRouteGraph} from './routeGraph';
import {pointAt,dist,curveLength} from './geometry';
import {reshapeEndpoints} from './editingGeometry';
import type {Point2D} from '../cad-geometry/types';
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
  const replacements={...doc.overlay.replacements},removed=new Set(doc.overlay.removed),attributes={...doc.overlay.attributes},lengths={...doc.overlay.lengths};
  const cadEdits={...doc.cadEdits},cadGroups={...doc.cadGroups},hidden=new Set(doc.hiddenRoutes??[]);
  const attrs=(id:string)=>({...doc.options.topology?.attributes?.[id],...attributes[id]});
  const written=(id:string)=>Object.hasOwn(lengths,id)?lengths[id]:doc.options.spatial?.routeLengthsMm?.[id];
  const put=(r:Route)=>{replacements[r.id]=r;removed.delete(r.id);};
  const remove=(id:string)=>{removed.add(id);hidden.delete(id);};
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
      curves.forEach((curve,i)=>{
        const old=byId.get(ids[i]??''),id=old?.id??JSON.stringify(['cad-part',change.id,i]);
        const prior=old??byId.get(ids[0])!;
        // Preserve physical data for unchanged rigid moves. A changed length or split
        // requires a new written dimension; keep the previous attribute data recoverable.
        put({...prior,id,curve,sourceIds:old?.sourceIds??[],graphicalWidthPt:prior.graphicalWidthPt});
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
          put({...prior,id,curve,sourceIds:[],componentHint:undefined,graphicalEndWidthsPt:undefined});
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
  return {...doc,cadEdits,cadGroups,hiddenRoutes:[...hidden],overlay:{...doc.overlay,replacements,removed:[...removed],attributes,lengths}};
}
