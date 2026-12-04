import type {AcquiredRegion,CurvePiece,RegionProfile,RegionResult,Route} from './contracts';
import type {Point2D} from '../cad-geometry/types';
import {pathGeometryBounds} from '../engineering-canvas/pathBounds';
import {schematicGroups,type SchematicGraph,type SchematicNode,type SchematicLinkKind,type SchematicNodeKind} from '../schematic/connectivity';
import {buildRouteGraph} from './routeGraph';
import {dimensionTexts} from './dimensions';
import {curveLength,dist,pointAt} from './geometry';
import {splitUniqueBranches} from './network';

const signalLayer=(s:string)=>/(?:^|[-_ .])(?:signal|signals|instrument|instr|control|pneumatic|electrical)(?:$|[-_ .])/i.test(s);
const processLayer=(s:string)=>/(?:^|[-_ .])(?:process|pipe|piping|pipeline|utility)(?:$|[-_ .])/i.test(s);
/** Source style classifies links, not physical pipes. Dashed unknown lines remain
 * unclassified unless explicitly interpreted as signals by the user. */
export function schematicRoutes(acquired:AcquiredRegion,pieces:readonly CurvePiece[],profile:RegionProfile):Route[]{
 const open=pieces.filter(p=>p.paint.includes('stroke')&&!p.closed&&!p.clipped&&curveLength(p.curve)>profile.tolerancePt);
 const routes:Route[]=open.map(p=>{
  const layer=p.layer??'',kind=signalLayer(layer)?'signal':processLayer(layer)?'process':p.dashed?(profile.schematicDashedSignals?'signal':'unknown'):'process';
  return {id:JSON.stringify(['schematic',p.id]),kind:'centerline',curve:p.curve,sourceIds:p.memberIds??[p.id],layer:p.layer,schematicKind:kind};
 });
 // Do not join signal and process paths at a graphical crossing. Preserve the
 // original geometry of unknown styles; allow manual reclassification later.
 const groups=new Map<string,Route[]>();
 for(const r of routes){const key=JSON.stringify([r.schematicKind,r.layer]);const list=groups.get(key)??[];list.push(r);groups.set(key,list);}
 const out=[...groups.values()].flatMap(rs=>rs[0].schematicKind==='process'&&profile.connectBranches!==false?splitUniqueBranches(rs,profile.tolerancePt):rs);
 return out;
}
export interface SchematicDevice {id:string;kind:Exclude<SchematicNodeKind,'junction'>;label:string;point:Point2D;sourcePathIds:readonly string[];portNodeIds:readonly string[]}
const tagKind=(text:string):SchematicDevice['kind']|undefined=>{
 const t=text.trim().toUpperCase();
 if(/^(?:TO|FROM)\s+\S/.test(t))return 'off-page';
 if(/^(?:XV|HV|MOV|SDV|ESDV|BDV|PCV|FCV|LCV|TCV)[- ]?\d+[A-Z0-9-]*$/.test(t))return 'valve';
 if(/^(?:[PFTL][ITCASR]{1,3}|PSV)[- ]?\d+[A-Z0-9-]*$/.test(t))return 'instrument';
 if(/^(?:P|V|E|T|TK|C|K|R|D)[- ]\d+[A-Z0-9-]*$/.test(t))return 'equipment';
};
export function deriveSchematic(result:RegionResult,legacy?:SchematicGraph,overrides:Readonly<Record<string,SchematicLinkKind|'unknown'>>={}){
 const graph:SchematicGraph={nodes:[],links:[]},nodes:SchematicNode[]=[],links:SchematicGraph['links'][number][]=[],unclassified:string[]=[];
 const groups=new Map<string,Route[]>();
 for(const route of result.routes){
  const kind=overrides[route.id]??route.schematicKind??'unknown';
  if(kind==='unknown'){unclassified.push(route.id);continue;}
  const list=groups.get(kind)??[];list.push(route);groups.set(kind,list);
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
 const labels=dimensionTexts(result).flatMap(t=>{const kind=tagKind(t.text);return kind?[{...t,kind}]:[];});
 const devices:SchematicDevice[]=[];
 // Labels contained in an actual closed symbol envelope are inventory candidates.
 // Each external port stays distinct; a shared device never shorts its ports.
 const closed=result.acquired.paths.flatMap(p=>{if(!p.analytic&&!p.subpaths.some(s=>s.isClosed))return [];const b=pathGeometryBounds(p);return b&&b.width>0&&b.height>0?[{p,b}]:[];});
 const tol=Math.max(.35,result.profile.tolerancePt*2);
 for(const label of labels){
  const candidates=closed.filter(({b})=>label.center.x>=b.x&&label.center.x<=b.x+b.width&&label.center.y>=b.y&&label.center.y<=b.y+b.height).sort((a,b)=>a.b.width*a.b.height-b.b.width*b.b.height);
  const c=candidates[0];if(!c)continue;
  const b=c.b,ports=nodes.filter(n=>{
    const p=n.point;if(p.x<b.x-tol||p.x>b.x+b.width+tol||p.y<b.y-tol||p.y>b.y+b.height+tol)return false;
    return Math.min(Math.abs(p.x-b.x),Math.abs(p.x-b.x-b.width),Math.abs(p.y-b.y),Math.abs(p.y-b.y-b.height))<=tol;
  });
  const id=JSON.stringify(['device',label.id,c.p.id]);
  if(devices.some(d=>d.sourcePathIds.includes(c.p.id)))continue;
  devices.push({id,kind:label.kind,label:label.text,point:label.center,sourcePathIds:[c.p.id],portNodeIds:ports.map(n=>n.id)});
 }
 const portOwners=new Map<string,SchematicDevice[]>();
 for(const d of devices)for(const id of d.portNodeIds){const a=portOwners.get(id)??[];a.push(d);portOwners.set(id,a);}
 for(const n of nodes){const owners=portOwners.get(n.id);if(owners?.length===1){n.kind=owners[0].kind;n.label=owners[0].label;}}
 // Existing user-authored schematic remains separate from reconstructed links.
 // Reuse established connectivity semantics without importing preview size limits.
 const combined:SchematicGraph={...graph,nodes:[...nodes,...(legacy?.nodes??[])],links:[...links,...(legacy?.links??[])]};
 return {graph:combined,devices,unclassified,processGroups:schematicGroups(combined,'process'),signalGroups:schematicGroups(combined,'signal'),unassociatedLabels:labels.filter(t=>!devices.some(d=>d.label===t.text))};
}
