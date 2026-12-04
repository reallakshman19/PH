import type {Point2D,AffineMatrix2D} from '../cad-geometry/types';
import type {RegionResult,Route} from './contracts';
import {reconstructRegion} from './reconstruct';
import {buildRouteGraph} from './routeGraph';
import type {BranchCandidate,RouteAttributes} from './topology';
import type {ComponentKind} from './components';
import type {EngineeringOptions} from './engineering';
import {buildEngineeringModel} from './engineering';
import {pointAt,dist,dot,sub,reverse} from './geometry';
import {applyUnifiedCad,type UnifiedCadData} from './unifiedCad';
import type {CadEditTransaction} from '../cad-modeling/cadProjectEditsStore';
import type {CadEditIntent} from '../engineering-canvas/cadEditBackend';
import {constructRoutes,type RouteConstruction} from './routeConstruction';
import {composePathTransform} from '../engineering-canvas/pathTransforms';
import {reshapeEndpoints,rotationMatrix,splitCurve,transformCurve} from './editingGeometry';

export interface EditOverlay {
  replacements:Readonly<Record<string,Route>>;
  removed:readonly string[];
  attributes:Readonly<Record<string,RouteAttributes>>;
  lengths:Readonly<Record<string,number|undefined>>;
  componentKinds:Readonly<Record<string,ComponentKind>>;
}
export interface EditDocument extends UnifiedCadData {base:RegionResult;overlay:EditOverlay;options:EngineeringOptions;serial:number}
export interface EditSession {present:EditDocument;past:readonly EditDocument[];future:readonly EditDocument[]}
export type EngineeringCommand=
  |{type:'batch';commands:readonly EngineeringCommand[]}
  |{type:'native-transaction';commands:CadEditTransaction;intent?:CadEditIntent}
  |{type:'move-node';nodeId:string;point:Point2D}
  |{type:'transform';routeIds:readonly string[];delta?:Point2D;pivot?:Point2D;degrees?:number;factor?:number;mirror?:'x'|'y';connected?:boolean}
  |{type:'copy';routeIds:readonly string[];delta:Point2D}
  |{type:'construct';routeIds:readonly string[];operation:RouteConstruction}
  |{type:'split';routeId:string;t:number;lengthsMm?:readonly [number,number]}
  |{type:'merge';routeIds:readonly [string,string]}
  |{type:'connect-branch';candidate:BranchCandidate;lengthsMm?:readonly [number,number]}
  |{type:'attributes';routeId:string;patch:RouteAttributes}
  |{type:'length';routeId:string;lengthMm?:number}
  |{type:'component';componentId:string;kind:ComponentKind}
  |{type:'add';route:Route;attributes?:RouteAttributes}
  |{type:'import-native';routes:readonly Route[]}
  |{type:'delete';routeIds:readonly string[]}
  |{type:'reprocess';profile:RegionResult['profile']}
  |{type:'replace-reconstruction';result:RegionResult}
  |{type:'options';options:EngineeringOptions};
export const createEditSession=(base:RegionResult,options:EngineeringOptions={}):EditSession=>({
  present:{base,options,serial:0,overlay:{replacements:{},removed:[],attributes:{},lengths:{},componentKinds:{}}},past:[],future:[]
});
export function editableRoutes(doc:EditDocument):Route[]{
  const map=new Map(doc.base.routes.map(r=>[r.id,r]));
  for(const r of Object.values(doc.overlay.replacements))map.set(r.id,r);
  for(const id of doc.overlay.removed)map.delete(id);
  return [...map.values()];
}
export function editedModel(doc:EditDocument){
  const routes=editableRoutes(doc),model=buildEngineeringModel({...doc.base,routes},{
    ...doc.options,spatial:{...doc.options.spatial,routeLengthsMm:{...doc.options.spatial?.routeLengthsMm,...doc.overlay.lengths}},
    topology:{...doc.options.topology,attributes:{...doc.options.topology?.attributes,...doc.overlay.attributes}}
  });
  return {...model,components:model.components.map(c=>({...c,kind:doc.overlay.componentKinds[c.id]??c.kind}))};
}
const finitePoint=(p:Point2D)=>Number.isFinite(p.x)&&Number.isFinite(p.y);
const knownLength=(doc:EditDocument,id:string)=>Object.hasOwn(doc.overlay.lengths,id)?doc.overlay.lengths[id]:doc.options.spatial?.routeLengthsMm?.[id];
function apply(doc:EditDocument,command:EngineeringCommand):EditDocument{
  if(command.type==='batch')return command.commands.reduce((current,next)=>apply(current,next),doc);
  if(command.type==='native-transaction')return applyUnifiedCad(doc,command.commands,command.intent);
  const current=editableRoutes(doc),byId=new Map(current.map(r=>[r.id,r]));
  const overlay={...doc.overlay,replacements:{...doc.overlay.replacements},removed:[...doc.overlay.removed],attributes:{...doc.overlay.attributes},lengths:{...doc.overlay.lengths},componentKinds:{...doc.overlay.componentKinds}};
  let base=doc.base,options=doc.options,serial=doc.serial;
  const put=(route:Route)=>{overlay.replacements[route.id]=route;overlay.removed=overlay.removed.filter(id=>id!==route.id);};
  const remove=(id:string)=>{if(!overlay.removed.includes(id))overlay.removed.push(id);};
  const nextId=(kind:string)=>{let id:string;do{id='v3/'+kind+'/'+(++serial);}while(byId.has(id)||Object.hasOwn(overlay.replacements,id));return id;};
  const graph=()=>buildRouteGraph(current,doc.options.topology?.tolerancePt??doc.base.profile.tolerancePt);
  const attrs=(id:string)=>({...doc.options.topology?.attributes?.[id],...overlay.attributes[id]});
  const moveNodes=(targets:ReadonlyMap<string,Point2D>,g=graph(),skip:ReadonlySet<string>=new Set())=>{
    for(const e of g.edges){
      if(skip.has(e.routeId))continue;
      const a=targets.get(e.start),b=targets.get(e.end);if(!a&&!b)continue;
      const route=byId.get(e.routeId);if(!route)continue;
      put({...route,curve:reshapeEndpoints(route.curve,a??pointAt(route.curve,0),b??pointAt(route.curve,1))});
    }
  };
  function split(route:Route,t:number,lengths?:readonly [number,number]){
    if(!(t>1e-8&&t<1-1e-8))return;
    const curves=splitCurve(route.curve,t),ids=[nextId('split'),nextId('split')] as const;
    const widths=route.graphicalEndWidthsPt,w=widths?widths[0]+t*(widths[1]-widths[0]):undefined;
    remove(route.id);
    curves.forEach((curve,i)=>{
      const graphicalEndWidthsPt=widths&&w!==undefined?(i===0?[widths[0],w] as const:[w,widths[1]] as const):undefined;
      put({...route,id:ids[i],curve,graphicalEndWidthsPt});
      overlay.attributes[ids[i]]={...attrs(route.id),physicalId:undefined};
      // Do not apportion a written NTS dimension by sheet proportions.
      if(lengths&&Number.isFinite(lengths[i])&&lengths[i]>0)overlay.lengths[ids[i]]=lengths[i];
      else if(base.profile.scale!=='scaled'||knownLength(doc,route.id)!==undefined)overlay.lengths[ids[i]]=undefined;
    });
    return ids;
  }
  switch(command.type){
    case 'move-node':{
      if(!finitePoint(command.point))return doc;
      const g=graph();if(!g.nodes.some(n=>n.id===command.nodeId))return doc;
      moveNodes(new Map([[command.nodeId,command.point]]),g);break;
    }
    case 'transform':{
      const chosen=new Set(command.routeIds.filter(id=>byId.has(id)));
      if(!chosen.size)return doc;
      let m:AffineMatrix2D=[1,0,0,1,0,0];
      const pivot=command.pivot??{x:0,y:0};
      if(command.degrees!==undefined&&Number.isFinite(command.degrees))m=rotationMatrix(pivot,command.degrees);
      if(command.factor!==undefined&&Number.isFinite(command.factor)&&command.factor>0)m=composePathTransform(m,pivot,{type:'scale',factor:command.factor});
      if(command.mirror)m=composePathTransform(m,pivot,{type:'mirror',axis:command.mirror});
      if(command.delta&&finitePoint(command.delta)){m[4]+=command.delta.x;m[5]+=command.delta.y;}
      const g=graph(),targets=new Map<string,Point2D>();
      for(const e of g.edges){
        if(!chosen.has(e.routeId))continue;
        const route=byId.get(e.routeId)!;const curve=transformCurve(route.curve,m);
        const scale=Math.hypot(m[0],m[1]);
        put({...route,curve,graphicalWidthPt:route.graphicalWidthPt===undefined?undefined:route.graphicalWidthPt*scale,
          graphicalEndWidthsPt:route.graphicalEndWidthsPt?[route.graphicalEndWidthsPt[0]*scale,route.graphicalEndWidthsPt[1]*scale]:undefined});targets.set(e.start,pointAt(curve,0));targets.set(e.end,pointAt(curve,1));
      }
      if(command.connected!==false)moveNodes(targets,g,chosen);break;
    }
    case 'construct':{
      const selected=command.routeIds.flatMap(id=>{const route=byId.get(id);return route?[route]:[];});
      const result=constructRoutes(selected,command.operation);
      for(const replacement of result.replacements){
        const route=byId.get(replacement.id);if(!route)continue;
        put({...route,curve:replacement.curve});
        // The old written length no longer describes the altered geometry.
        overlay.lengths[route.id]=undefined;
      }
      for(const addition of result.additions){
        const route=byId.get(addition.sourceRouteId);if(!route)continue;
        const id=nextId(command.operation.kind);
        put({...route,id,sourceIds:[],curve:addition.curve,componentHint:undefined,graphicalEndWidthsPt:undefined});
        overlay.attributes[id]={...attrs(route.id),physicalId:undefined};
        if(command.operation.kind==='offset'){
          const length=knownLength(doc,route.id);
          // A straight parallel offset retains length; an offset arc does not.
          if(route.curve.kind==='line'&&length!==undefined)overlay.lengths[id]=length;
        }
      }
      break;
    }
    case 'copy':{
      if(!finitePoint(command.delta))return doc;
      for(const sourceId of new Set(command.routeIds)){
        const route=byId.get(sourceId);if(!route)continue;
        const id=nextId('copy');put({...route,id,sourceIds:[],curve:transformCurve(route.curve,[1,0,0,1,command.delta.x,command.delta.y])});
        overlay.attributes[id]={...attrs(sourceId),physicalId:undefined};
        const length=knownLength(doc,sourceId);if(length!==undefined)overlay.lengths[id]=length;
      }
      break;
    }
    case 'split':{
      const route=byId.get(command.routeId);if(!route||!split(route,command.t,command.lengthsMm))return doc;break;
    }
    case 'connect-branch':{
      const g=graph(),node=g.nodes.find(n=>n.id===command.candidate.nodeId),header=byId.get(command.candidate.headerRouteId);
      if(!node||!header||!split(header,command.candidate.t,command.lengthsMm))return doc;
      moveNodes(new Map([[node.id,pointAt(header.curve,command.candidate.t)]]),g,new Set([header.id]));break;
    }
    case 'merge':{
      const [a,b]=command.routeIds.map(id=>byId.get(id));
      if(!a||!b||a.id===b.id||a.curve.kind!=='line'||b.curve.kind!=='line'||a.layer!==b.layer)return doc;
      const tol=base.profile.tolerancePt;
      const pairs=[{x:a.curve,y:b.curve},{x:reverse(a.curve),y:b.curve},{x:a.curve,y:reverse(b.curve)},{x:reverse(a.curve),y:reverse(b.curve)}];
      const pair=pairs.find(p=>dist(pointAt(p.x,1),pointAt(p.y,0))<=tol);
      if(!pair)return doc;
      const join=pointAt(pair.x,1),start=pointAt(pair.x,0),end=pointAt(pair.y,1),u=sub(join,start),v=sub(end,join);
      if(dot(u,v)<=0||Math.abs(u.x*v.y-u.y*v.x)>tol*Math.max(dist(start,join),dist(join,end)))return doc;
      const g=graph(),node=g.nodes.find(n=>dist(n.point,join)<=tol&&n.ports.some(p=>p.routeId===a.id)&&n.ports.some(p=>p.routeId===b.id));
      if(node&&node.ports.length>2)return doc;
      const id=nextId('merge'),aa=attrs(a.id),bb=attrs(b.id);
      // A conflicting attribute stays unspecified in the merged route, not silently selected.
      const common=Object.fromEntries(Object.entries(aa).filter(([k,v])=>v===bb[k as keyof RouteAttributes])) as RouteAttributes;
      remove(a.id);remove(b.id);
      put({...a,id,curve:{kind:'line',line:{a:start,b:end}},sourceIds:[...new Set([...a.sourceIds,...b.sourceIds])],
        graphicalWidthPt:a.graphicalWidthPt===b.graphicalWidthPt?a.graphicalWidthPt:undefined,graphicalEndWidthsPt:undefined,componentHint:undefined});
      overlay.attributes[id]={...common,physicalId:undefined};
      const la=knownLength(doc,a.id),lb=knownLength(doc,b.id);
      overlay.lengths[id]=la!==undefined&&lb!==undefined&&Number.isFinite(la+lb)?la+lb:undefined;
      break;
    }
    case 'attributes':{overlay.attributes[command.routeId]={...attrs(command.routeId),...command.patch};break;}
    case 'length':{overlay.lengths[command.routeId]=command.lengthMm!==undefined&&Number.isFinite(command.lengthMm)&&command.lengthMm>0?command.lengthMm:undefined;break;}
    case 'component':{overlay.componentKinds[command.componentId]=command.kind;break;}
    case 'import-native':{
      for(const route of command.routes)put(route);
      break;
    }
    case 'add':{put(command.route);if(command.attributes)overlay.attributes[command.route.id]={...command.attributes};break;}
    case 'delete':{command.routeIds.forEach(remove);break;}
    case 'replace-reconstruction':
    case 'reprocess':{
      const next=command.type==='replace-reconstruction'?command.result:reconstructRegion(base.acquired,command.profile);
      // Preserve edited geometry even when the representation no longer produces that ID.
      // Suppress newly reconstructed exact-source alternatives to edited or deleted routes.
      const edited=current.filter(r=>Object.hasOwn(overlay.replacements,r.id));
      const retired=base.routes.filter(r=>overlay.removed.includes(r.id));
      const old=[...edited,...retired];
      const sourceKey=(r:Route)=>JSON.stringify([...r.sourceIds].sort());
      const keys=new Set(old.map(sourceKey));
      const keep=new Set(edited.map(r=>r.id));
      for(const r of next.routes)if(keys.has(sourceKey(r))&&!keep.has(r.id))remove(r.id);
      base=next;break;
    }
    case 'options':{options=command.options;break;}
  }
  return {...doc,base,overlay,options,serial};
}
/** One user action, including edits to connected routes, is one undo transaction. */
export function dispatchEngineering(session:EditSession,command:EngineeringCommand):EditSession{
  const present=apply(session.present,command);
  return present===session.present?session:{present,past:[...session.past,session.present],future:[]};
}
export function undoEngineering(session:EditSession):EditSession{
  const present=session.past.at(-1);return present?{present,past:session.past.slice(0,-1),future:[session.present,...session.future]}:session;
}
export function redoEngineering(session:EditSession):EditSession{
  const present=session.future[0];return present?{present,past:[...session.past,session.present],future:session.future.slice(1)}:session;
}
