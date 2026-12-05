import type {AcquiredRegion,CurvePiece,RegionProfile,RegionResult,Route} from './contracts';
import type {Point2D} from '../cad-geometry/types';
import {pathSegments} from '../engineering-canvas/curveIntersections';
import {pathGeometryBounds} from '../engineering-canvas/pathBounds';
import {schematicGroups,type SchematicGraph,type SchematicNode,type SchematicLinkKind,type SchematicNodeKind} from '../schematic/connectivity';
import {applySourceDotJunctions} from './schematicJunctions';
import {buildRouteGraph} from './routeGraph';
import {dimensionTexts,type DimensionText} from './dimensions';
import {curveLength,dist,pointAt} from './geometry';
import {splitUniqueBranches} from './network';
import {matchSymbols,matchMultiSegmentSymbols,type SymbolTemplate} from './components';

const signalLayer=(s:string)=>/(?:^|[-_ .])(?:signal|signals|instrument|instr|control|pneumatic|electrical)(?:$|[-_ .])/i.test(s);
const processLayer=(s:string)=>/(?:^|[-_ .])(?:process|pipe|piping|pipeline|utility)(?:$|[-_ .])/i.test(s);
/** Source style classifies links, not physical pipes. Unlayered solid and dashed lines
 * remain unclassified unless classified by layer or user override, or a filled source
 * dot directly witnesses a compatible set of unlayered solid legs. */
export function schematicRoutes(pieces:readonly CurvePiece[],profile:RegionProfile,acquired?:AcquiredRegion,allPieces=pieces):Route[]{
 const open=pieces.filter(p=>p.paint.includes('stroke')&&!p.closed&&!p.clipped&&curveLength(p.curve)>profile.tolerancePt);
 const base:Route[]=open.map(p=>{
  const layer=p.layer??'',kind=signalLayer(layer)?'signal':processLayer(layer)?'process':p.dashed&&profile.schematicDashedSignals?'signal':'unknown';
  return {id:JSON.stringify(['schematic',p.id]),kind:'centerline',curve:p.curve,sourceIds:p.memberIds??[p.id],layer:p.layer,schematicKind:kind};
 });
 const routes=acquired&&profile.connectBranches!==false?applySourceDotJunctions(base,open,allPieces,acquired,profile):base;
 // Do not join signal and process paths at a graphical crossing. Preserve the
 // original geometry of unknown styles; allow manual reclassification later.
 const groups=new Map<string,Route[]>();
 for(const r of routes){const key=JSON.stringify([r.schematicKind,r.layer]);const list=groups.get(key)??[];list.push(r);groups.set(key,list);}
 const out=[...groups.values()].flatMap(rs=>{
  if(rs[0].schematicKind!=='process'||profile.connectBranches===false)return rs;
  return [...splitUniqueBranches(rs.filter(r=>!r.schematicJunctions),profile.tolerancePt),...rs.filter(r=>r.schematicJunctions)];
 });
 return out;
}
export interface SchematicDevice {id:string;kind:Exclude<SchematicNodeKind,'junction'>;label:string;point:Point2D;sourcePathIds:readonly string[];portNodeIds:readonly string[];matchedTemplateId?:string}
const AREA_PREFIX='(?:\\d{1,4}[A-Z]?[- ])?';
const VALVE_RE=new RegExp(`^${AREA_PREFIX}(?:XV|HV|MOV|SDV|ESDV|BDV|PCV|FCV|LCV|TCV|UZV)[- ]?\\d+[A-Z0-9/-]*$`,'i');
const INST_RE=new RegExp(`^${AREA_PREFIX}(?:[PFTL][ITCASRG]{1,3}|PSV|YI|HS|AZT|YXA|PZI|ZS|UZY)[- ]?\\d+[A-Z0-9/-]*$`,'i');
const EQUIP_RE=new RegExp(`^${AREA_PREFIX}(?:P|V|E|T|TK|C|K|R|D)[- ]\\d+[A-Z0-9/-]*$`,'i');
const tagKind=(text:string):SchematicDevice['kind']|undefined=>{
 const t=text.trim().toUpperCase();
 if(/^(?:TO|FROM)\s+[A-Z0-9_-]{2,}/.test(t)&&!/[.]$/.test(t))return 'off-page';
 if(VALVE_RE.test(t))return 'valve';
 if(INST_RE.test(t))return 'instrument';
 if(EQUIP_RE.test(t))return 'equipment';
};
const schematicDeviceKind=(kind:SymbolTemplate['kind']):SchematicDevice['kind']=>
  kind==='valve'||kind==='instrument'?kind:'equipment';
export function deriveSchematic(
  result:RegionResult,
  legacy?:SchematicGraph,
  overrides:Readonly<Record<string,SchematicLinkKind|'unknown'>>={},
  templates:readonly SymbolTemplate[]=[],
){
 const graph:SchematicGraph={nodes:[],links:[]},nodes:SchematicNode[]=[],links:SchematicGraph['links'][number][]=[],unclassified:string[]=[];
 const groups=new Map<string,Route[]>();
 for(const route of result.routes){
  const kind=overrides[route.id]??route.schematicKind??'unknown';
  if(kind==='unknown'){unclassified.push(route.id);continue;}
  const list=groups.get(kind)??[];list.push(kind===route.schematicKind?route:{...route,schematicKind:kind as SchematicLinkKind,schematicJunctions:undefined});groups.set(kind,list);
 }
 for(const [kind,rs] of groups){
  const g=buildRouteGraph(rs,result.profile.tolerancePt),byRoute=new Map(rs.map(r=>[r.id,r]));
  const nodeId=(id:string)=>JSON.stringify(['pid',kind,id]);
  nodes.push(...g.nodes.map(n=>({id:nodeId(n.id),kind:'junction' as const,label:'',point:n.point})));
  for(const e of g.edges){
   const r=byRoute.get(e.routeId)!;if(e.start===e.end)continue;
   const waypoints=r.curve.kind==='line'?[]:Array.from({length:15},(_,i)=>pointAt(r.curve,(i+1)/16));
   links.push({id:r.id,kind:kind as SchematicLinkKind,from:nodeId(e.start),to:nodeId(e.end),waypoints});
  }
 }
 const rawTexts:DimensionText[]=dimensionTexts(result);
 const labels=rawTexts.flatMap(t=>{const kind=tagKind(t.text);return kind?[{...t,kind}]:[];});
 const devices:SchematicDevice[]=[];
 // Labels contained in an actual closed symbol envelope are inventory candidates.
 // Each external port stays distinct; a shared device never shorts its ports.
 const closed=result.acquired.paths.flatMap(p=>{if(!p.analytic&&!p.subpaths.some(s=>s.isClosed))return [];const b=pathGeometryBounds(p);return b&&b.width>0&&b.height>0?[{p,b}]:[];});
 const tol=Math.max(.35,result.profile.tolerancePt*2);
 const portsForEnvelope=(b:{x:number;y:number;width:number;height:number})=>nodes.filter(n=>{
  const p=n.point;if(p.x<b.x-tol||p.x>b.x+b.width+tol||p.y<b.y-tol||p.y>b.y+b.height+tol)return false;
  return Math.min(Math.abs(p.x-b.x),Math.abs(p.x-b.x-b.width),Math.abs(p.y-b.y),Math.abs(p.y-b.y-b.height))<=tol;
 });
 for(const label of labels){
  const candidates=closed.filter(({b})=>label.center.x>=b.x&&label.center.x<=b.x+b.width&&label.center.y>=b.y&&label.center.y<=b.y+b.height).sort((a,b)=>a.b.width*a.b.height-b.b.width*b.b.height);
  const c=candidates[0];if(!c)continue;
  const ports=portsForEnvelope(c.b);
  const id=JSON.stringify(['device',label.id,c.p.id]);
  if(devices.some(d=>d.sourcePathIds.includes(c.p.id)))continue;
  devices.push({id,kind:label.kind,label:label.text,point:label.center,sourcePathIds:[c.p.id],portNodeIds:ports.map(n=>n.id)});
 }
 // Coalesce vertically stacked tokens inside unassociated closed symbol envelopes (e.g. 11 / YI / 10132 -> 11-YI-10132).
 for(const c of closed){
  if(devices.some(d=>d.sourcePathIds.includes(c.p.id)))continue;
  const insideTexts=rawTexts
   .filter(t=>t.center.x>=c.b.x&&t.center.x<=c.b.x+c.b.width&&t.center.y>=c.b.y&&t.center.y<=c.b.y+c.b.height)
   .sort((a,b)=>a.center.y-b.center.y||a.center.x-b.center.x);
  if(insideTexts.length>=2){
   const stacked=insideTexts.map(t=>t.text.trim()).filter(Boolean);
   const combined=stacked.join('-');
   const combinedNoUnit=stacked.slice(1).join('-');
   const kind=tagKind(combined)??(stacked.length>=3?tagKind(combinedNoUnit):undefined);
   if(kind){
    const chosen=tagKind(combined)?combined:combinedNoUnit;
    const ports=portsForEnvelope(c.b);
    devices.push({
     id:JSON.stringify(['device-stack',c.p.id,chosen]),kind,label:chosen,
     point:{x:c.b.x+c.b.width/2,y:c.b.y+c.b.height/2},sourcePathIds:[c.p.id],portNodeIds:ports.map(n=>n.id),
    });
    continue;
   }
  }
  if(templates.length){
   const segs=pathSegments(c.p).flatMap(s=>{
    if(s.kind==='line')return [{a:s.line.a,b:s.line.b}];
    const steps=4,out:{a:Point2D;b:Point2D}[]=[];let prev=pointAt(s,0);
    for(let i=1;i<=steps;i++){const next=pointAt(s,i/steps);if(dist(prev,next)>1e-6)out.push({a:prev,b:next});prev=next;}
    return out;
   });
   if(segs.length){
    const ports=portsForEnvelope(c.b);
    const best=matchSymbols({id:c.p.id,ports:ports.length,segments:segs,portPoints:ports.map(n=>n.point)},templates)[0];
    if(best&&best.error<=0.25){
     const center={x:c.b.x+c.b.width/2,y:c.b.y+c.b.height/2};
     const nearbyLabel=rawTexts.find(t=>t.center.x>=c.b.x&&t.center.x<=c.b.x+c.b.width&&t.center.y>=c.b.y&&t.center.y<=c.b.y+c.b.height)?.text??best.templateId;
     devices.push({
      id:JSON.stringify(['device-tpl',c.p.id,best.templateId]),
      kind:schematicDeviceKind(best.kind),label:nearbyLabel,point:center,
      sourcePathIds:[c.p.id],portNodeIds:ports.map(n=>n.id),matchedTemplateId:best.templateId,
     });
    }
   }
  }
 }
 if(templates.length){
  const fullGraph=buildRouteGraph(result.routes,result.profile.tolerancePt);
  const grouped=matchMultiSegmentSymbols(result.routes,{graph:fullGraph,branches:[],joins:[],branchCandidates:[]},templates);
  for(const m of grouped){
   if(devices.some(d=>d.sourcePathIds.some(id=>m.routeIds.includes(id))))continue;
   const nearbyLabel=rawTexts.find(t=>dist(t.center,m.point)<=tol*10)?.text??m.match.templateId;
   devices.push({
    id:JSON.stringify(['device-multi',m.match.templateId,...m.routeIds.slice().sort()]),
    kind:schematicDeviceKind(m.match.kind),label:nearbyLabel,point:m.point,
    sourcePathIds:m.routeIds,portNodeIds:m.nodeIds.map(id=>JSON.stringify(['pid','process',id])).filter(id=>nodes.some(n=>n.id===id)),
    matchedTemplateId:m.match.templateId,
   });
  }
 }
 const portOwners=new Map<string,SchematicDevice[]>();
 for(const d of devices)for(const id of d.portNodeIds){const a=portOwners.get(id)??[];a.push(d);portOwners.set(id,a);}
 for(const n of nodes){const owners=portOwners.get(n.id);if(owners?.length===1){n.kind=owners[0].kind;n.label=owners[0].label;}}
 // Existing user-authored schematic remains separate from reconstructed links.
 // Reuse established connectivity semantics without importing preview size limits.
 const combined:SchematicGraph={...graph,nodes:[...nodes,...(legacy?.nodes??[])],links:[...links,...(legacy?.links??[])]};
 return {graph:combined,devices,unclassified,processGroups:schematicGroups(combined,'process'),signalGroups:schematicGroups(combined,'signal'),unassociatedLabels:labels.filter(t=>!devices.some(d=>d.label===t.text))};
}
