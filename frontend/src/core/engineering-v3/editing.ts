import type {Point2D,AffineMatrix2D} from '../cad-geometry/types';
import type {RegionProfile,RegionResult,Route} from './contracts';
import {reconstructRegion} from './reconstruct';
import {sourceOfEngineeringRoute} from './rasterAttribution';
import {buildRouteGraph} from './routeGraph';
import type {BranchCandidate,RouteAttributes} from './topology';
import type {ComponentKind} from './components';
import type {EngineeringOptions} from './engineering';
import {buildEngineeringModel} from './engineering';
import {pointAt,dist,dot,sub,reverse,intervalsOverlap,mergeIntervals,sliceSourceIntervals,survivingCurveSlices,sliceCurveFraction} from './geometry';
import type {ResolvedRegionProfile} from './regionProfile';
import {applyUnifiedCad,type UnifiedCadData} from './unifiedCad';
import type {CadEditTransaction} from '../cad-modeling/cadProjectEditsStore';
import type {CadEditIntent} from '../engineering-canvas/cadEditBackend';
import {constructRoutes,type RouteConstruction} from './routeConstruction';
import {composePathTransform} from '../engineering-canvas/pathTransforms';
import {reshapeEndpoints,rotationMatrix,splitCurve,transformCurve} from './editingGeometry';

export interface EditOverlay {
  replacements:Readonly<Record<string,Route>>;
  removed:readonly string[];
  retiredRoutes?:readonly Route[];
  attributes:Readonly<Record<string,RouteAttributes>>;
  lengths:Readonly<Record<string,number|undefined>>;
  componentKinds:Readonly<Record<string,ComponentKind>>;
  clearedMaterialLinks?:readonly string[];
  clearedCoordinateLinks?:readonly string[];
}
export interface EditDocument extends UnifiedCadData {base:RegionResult;resolvedProfile?:ResolvedRegionProfile;overlay:EditOverlay;options:EngineeringOptions;serial:number}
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
  |{type:'set-material-link';componentId:string;scheduleRowKey?:string}
  |{type:'clear-material-link';componentId:string}
  |{type:'clear-coordinate-link';targetId:string}
  |{type:'add';route:Route;attributes?:RouteAttributes}
  |{type:'import-native';routes:readonly Route[]}
  |{type:'delete';routeIds:readonly string[]}
  |{type:'calibrate';mmPerPt?:number;scale?:RegionProfile['scale']}
  |{type:'reprocess';profile:RegionResult['profile'];resolvedProfile?:ResolvedRegionProfile}
  |{type:'replace-reconstruction';result:RegionResult;resolvedProfile?:ResolvedRegionProfile}
  |{type:'options';options:EngineeringOptions};
export const createEditSession=(base:RegionResult,options:EngineeringOptions={},resolvedProfile?:ResolvedRegionProfile):EditSession=>({
  present:{base,...(resolvedProfile?{resolvedProfile}:{}),options,serial:0,overlay:{replacements:{},removed:[],attributes:{},lengths:{},componentKinds:{}}},past:[],future:[]
});
export function editableRoutes(doc:EditDocument):Route[]{
  const map=new Map(doc.base.routes.map(r=>[r.id,r]));
  for(const r of Object.values(doc.overlay.replacements))map.set(r.id,r);
  for(const id of doc.overlay.removed)map.delete(id);
  return [...map.values()];
}
export function editedModel(doc:EditDocument){
  const routes=doc.base.profile.view==='section'?[]:editableRoutes(doc);
  return buildEngineeringModel({...doc.base,routes},{
    ...doc.options,
    spatial:{...doc.options.spatial,routeLengthsMm:{...doc.options.spatial?.routeLengthsMm,...doc.overlay.lengths}},
    topology:{...doc.options.topology,attributes:{...doc.options.topology?.attributes,...doc.overlay.attributes}},
    componentKinds:{...doc.options.componentKinds,...doc.overlay.componentKinds},
    clearedMaterialLinks:[...(doc.options.clearedMaterialLinks??[]),...(doc.overlay.clearedMaterialLinks??[])],
    clearedCoordinateLinks:[...(doc.options.clearedCoordinateLinks??[]),...(doc.overlay.clearedCoordinateLinks??[])],
  });
}
const finitePoint=(p:Point2D)=>Number.isFinite(p.x)&&Number.isFinite(p.y);
const knownLength=(doc:EditDocument,id:string)=>Object.hasOwn(doc.overlay.lengths,id)?doc.overlay.lengths[id]:doc.options.spatial?.routeLengthsMm?.[id];
function apply(doc:EditDocument,command:EngineeringCommand):EditDocument{
  if(command.type==='batch')return command.commands.reduce((current,next)=>apply(current,next),doc);
  if(command.type==='native-transaction')return applyUnifiedCad(doc,command.commands,command.intent);
  const current=editableRoutes(doc),byId=new Map(current.map(r=>[r.id,r]));
  const overlay:{
    replacements:Record<string,Route>;
    removed:string[];
    retiredRoutes?:Route[];
    attributes:Record<string,RouteAttributes>;
    lengths:Record<string,number|undefined>;
    componentKinds:Record<string,ComponentKind>;
    clearedMaterialLinks?:string[];
    clearedCoordinateLinks?:string[];
  }={
    replacements:{...doc.overlay.replacements},
    removed:[...doc.overlay.removed],
    ...(doc.overlay.retiredRoutes?{retiredRoutes:[...doc.overlay.retiredRoutes]}:{}),
    attributes:{...doc.overlay.attributes},
    lengths:{...doc.overlay.lengths},
    componentKinds:{...doc.overlay.componentKinds},
    ...(doc.overlay.clearedMaterialLinks?{clearedMaterialLinks:[...doc.overlay.clearedMaterialLinks]}:{}),
    ...(doc.overlay.clearedCoordinateLinks?{clearedCoordinateLinks:[...doc.overlay.clearedCoordinateLinks]}:{}),
  };
  let base=doc.base,resolvedProfile=doc.resolvedProfile,options=doc.options,serial=doc.serial;
  const put=(route:Route)=>{overlay.replacements[route.id]=route;overlay.removed=overlay.removed.filter(id=>id!==route.id);};
  const remove=(id:string)=>{
    if(!overlay.removed.includes(id))overlay.removed.push(id);
    const hit=byId.get(id)??base.routes.find(r=>r.id===id);
    if(hit&&(hit.sourceIds.length||hit.sourceIntervals?.length)){
      const existing=overlay.retiredRoutes??[];
      if(!existing.some(r=>r.id===hit.id))overlay.retiredRoutes=[...existing,hit];
    }
  };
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
      const sourceIntervals=i===0?sliceSourceIntervals(route.sourceIntervals,0,t):sliceSourceIntervals(route.sourceIntervals,t,1);
      put({...route,id:ids[i],curve,...(sourceIntervals?.length?{sourceIntervals}:{}),graphicalEndWidthsPt});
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
        put({...route,id,sourceIds:[],sourceIntervals:undefined,acquisitionSource:'authored',curve:addition.curve,componentHint:undefined,graphicalEndWidthsPt:undefined});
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
        const id=nextId('copy');put({...route,id,sourceIds:[],sourceIntervals:undefined,acquisitionSource:'authored',curve:transformCurve(route.curve,[1,0,0,1,command.delta.x,command.delta.y])});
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
      const sourceIntervals=mergeIntervals([...(a.sourceIntervals??[]),...(b.sourceIntervals??[])]);
      const aSource=sourceOfEngineeringRoute(a),bSource=sourceOfEngineeringRoute(b);
      put({...a,id,acquisitionSource:aSource===bSource?aSource:'mixed',curve:{kind:'line',line:{a:start,b:end}},sourceIds:[...new Set([...a.sourceIds,...b.sourceIds])],
        ...(sourceIntervals.length?{sourceIntervals}:{}),
        graphicalWidthPt:a.graphicalWidthPt===b.graphicalWidthPt?a.graphicalWidthPt:undefined,graphicalEndWidthsPt:undefined,componentHint:undefined});
      overlay.attributes[id]={...common,physicalId:undefined};
      const la=knownLength(doc,a.id),lb=knownLength(doc,b.id);
      overlay.lengths[id]=la!==undefined&&lb!==undefined&&Number.isFinite(la+lb)?la+lb:undefined;
      break;
    }
    case 'attributes':{overlay.attributes[command.routeId]={...attrs(command.routeId),...command.patch};break;}
    case 'length':{overlay.lengths[command.routeId]=command.lengthMm!==undefined&&Number.isFinite(command.lengthMm)&&command.lengthMm>0?command.lengthMm:undefined;break;}
    case 'component':{overlay.componentKinds[command.componentId]=command.kind;break;}
    case 'set-material-link':{
      const links={...(options.materialLinks??{})};
      if(command.scheduleRowKey){
        links[command.componentId]=command.scheduleRowKey;
        overlay.clearedMaterialLinks=(overlay.clearedMaterialLinks??[]).filter(id=>id!==command.componentId);
      }else{
        delete links[command.componentId];
      }
      options={...options,materialLinks:links};
      break;
    }
    case 'clear-material-link':{
      const links={...(options.materialLinks??{})};
      delete links[command.componentId];
      options={...options,materialLinks:links};
      const cleared=new Set(overlay.clearedMaterialLinks??[]);
      cleared.add(command.componentId);
      overlay.clearedMaterialLinks=[...cleared];
      break;
    }
    case 'clear-coordinate-link':{
      const cleared=new Set(overlay.clearedCoordinateLinks??[]);
      cleared.add(command.targetId);
      overlay.clearedCoordinateLinks=[...cleared];
      break;
    }
    case 'import-native':{
      for(const route of command.routes)put(route);
      break;
    }
    case 'add':{put(command.route);if(command.attributes)overlay.attributes[command.route.id]={...command.attributes};break;}
    case 'delete':{command.routeIds.forEach(remove);break;}
    case 'replace-reconstruction':
    case 'reprocess':{
      const next=command.type==='replace-reconstruction'?command.result:reconstructRegion(base.acquired,command.profile);
      if(command.resolvedProfile)resolvedProfile=command.resolvedProfile;
      // Preserve edited geometry and deletions across profile changes via source intervals & lineage (C00.12a / IR-209).
      const edited=current.filter(r=>Object.hasOwn(overlay.replacements,r.id));
      const retiredMap=new Map<string,Route>();
      for(const r of overlay.retiredRoutes??[])retiredMap.set(r.id,r);
      for(const r of base.routes)if(overlay.removed.includes(r.id))retiredMap.set(r.id,r);
      const retired=[...retiredMap.values()];
      const oldOwned=[...edited,...retired];
      const ownedIntervals=oldOwned.flatMap(r=>r.sourceIntervals??[]);
      const keep=new Set(edited.map(r=>r.id));
      const overlaps=(a:Route,b:Route)=>{
        if(a.sourceIntervals?.length&&b.sourceIntervals?.length)return intervalsOverlap(a.sourceIntervals,b.sourceIntervals);
        if(!a.sourceIds.length||!b.sourceIds.length)return false;
        const bSet=new Set(b.sourceIds);
        return a.sourceIds.some(id=>bSet.has(id));
      };
      const remapFromOld=(cand:Route,oldR:Route)=>{
        if(overlay.attributes[oldR.id]&&!overlay.attributes[cand.id]){
          overlay.attributes[cand.id]={...overlay.attributes[oldR.id]};
        }
        if(Object.hasOwn(overlay.lengths,oldR.id)&&!Object.hasOwn(overlay.lengths,cand.id)){
          overlay.lengths[cand.id]=overlay.lengths[oldR.id];
        }
        const oldCompId=JSON.stringify(['component',oldR.id]);
        const newCompId=JSON.stringify(['component',cand.id]);
        if(overlay.componentKinds[oldCompId]&&!overlay.componentKinds[newCompId]){
          overlay.componentKinds[newCompId]=overlay.componentKinds[oldCompId];
        }
        if(overlay.clearedMaterialLinks?.includes(oldCompId)&&!overlay.clearedMaterialLinks.includes(newCompId)){
          overlay.clearedMaterialLinks=[...overlay.clearedMaterialLinks,newCompId];
        }
        if(options.materialLinks?.[oldCompId]&&!options.materialLinks[newCompId]){
          options={...options,materialLinks:{...options.materialLinks,[newCompId]:options.materialLinks[oldCompId]}};
        }
        if(overlay.clearedCoordinateLinks?.includes(oldR.id)&&!overlay.clearedCoordinateLinks.includes(cand.id)){
          overlay.clearedCoordinateLinks=[...overlay.clearedCoordinateLinks,cand.id];
        }
      };
      const updatedRoutes:Route[]=[];
      const retainedCompoundIds=new Set<string>();
      let unresolvedCompound=0;
      for(const cand of next.routes){
        if(keep.has(cand.id)){updatedRoutes.push(cand);continue;}
        if(cand.sourceIntervals?.length&&ownedIntervals.length&&oldOwned.some(oldR=>oldR.sourceIntervals?.length&&intervalsOverlap(oldR.sourceIntervals,cand.sourceIntervals!))){
          const slices=survivingCurveSlices(cand.sourceIntervals,ownedIntervals);
          if(!slices.length){
            if(!overlay.removed.includes(cand.id))overlay.removed.push(cand.id);
            continue;
          }
          const isFull=slices.length===1&&slices[0].f0<=1e-5&&slices[0].f1>=1-1e-5;
          if(!isFull){
            if(cand.sourceIntervals.length!==1||sourceOfEngineeringRoute(cand)!=='native'){
              // Compound and raster lineage is not a parameter map: paired
              // faces can cover the same curve and raster IDs can be crop-local.
              // Preserve proven prior fragments instead of inventing a new cut.
              unresolvedCompound++;
              for(const prior of base.routes){
                if(!prior.sourceIntervals?.length||retainedCompoundIds.has(prior.id)
                  ||overlay.removed.includes(prior.id)||keep.has(prior.id)||!overlaps(prior,cand)
                  ||intervalsOverlap(prior.sourceIntervals,ownedIntervals))continue;
                retainedCompoundIds.add(prior.id);
                if(!updatedRoutes.some(r=>r.id===prior.id))updatedRoutes.push(prior);
              }
              continue;
            }
            slices.forEach(s=>{
              const sliceRoute:Route={
                ...cand,
                // Deleting the first remnant must not rename another remnant
                // to the deleted one's ID on the next reconstruction.
                id:JSON.stringify([cand.id,'remnant-source',s.intervals.map(iv=>[
                  iv.pageId??iv.pageNumber??null,iv.pathId,iv.segmentIndex,iv.t0,iv.t1,
                ]).map(interval=>JSON.stringify(interval)).sort()]),
                curve:sliceCurveFraction(cand.curve,s.f0,s.f1),
                sourceIntervals:s.intervals,
              };
              const matchedOld=base.routes.find(oldR=>oldR.id!==sliceRoute.id&&!overlay.removed.includes(oldR.id)&&overlaps(oldR,sliceRoute));
              if(matchedOld)remapFromOld(sliceRoute,matchedOld);
              updatedRoutes.push(sliceRoute);
            });
            continue;
          }
        }else if(oldOwned.some(oldRoute=>overlaps(oldRoute,cand))){
          if(!overlay.removed.includes(cand.id))overlay.removed.push(cand.id);
          continue;
        }
        // Remap manual annotations, lengths, component kinds and cleared links onto replacement IDs.
        const matchedOld=base.routes.find(oldR=>oldR.id!==cand.id&&!overlay.removed.includes(oldR.id)&&overlaps(oldR,cand));
        if(matchedOld)remapFromOld(cand,matchedOld);
        updatedRoutes.push(cand);
      }
      const seenRoutes=new Set<string>();
      const routes=updatedRoutes.filter(route=>{
        if(seenRoutes.has(route.id))return false;
        seenRoutes.add(route.id);return true;
      });
      base={...next,routes,notes:unresolvedCompound?[
        ...next.notes,
        `Retained verified prior geometry for ${unresolvedCompound} partially owned compound or raster route(s); no new cut was inferred.`,
      ]:next.notes};break;
    }
    case 'calibrate':{
      const mmPerPt=command.mmPerPt!==undefined&&Number.isFinite(command.mmPerPt)&&command.mmPerPt>0?command.mmPerPt:undefined;
      options={...options,spatial:{...options.spatial,mmPerPt}};
      if(command.scale&&command.scale!==base.profile.scale){
        base={...base,profile:{...base.profile,scale:command.scale}};
        if(resolvedProfile)resolvedProfile={...resolvedProfile,engineeringProfile:base.profile};
      }
      break;
    }
    case 'options':{options=command.options;break;}
  }
  return {...doc,base,...(resolvedProfile?{resolvedProfile}:{}),overlay,options,serial};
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
