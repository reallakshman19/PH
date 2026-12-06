import type { SceneRect, SourceScenePath } from '../cad-geometry/sourceScene';
import { sceneIntersects } from '../cad-geometry/sourceScene';
import { expandBounds, pathGeometryBounds, pathPaintBounds } from './pathBounds';
import type { AffineMatrix2D } from '../cad-geometry/types';
import { withCadPaint, type CadPaintPatch } from './pathAppearance';
import { transformNativePath } from './pathTransforms';

export interface PathPlacement {
  readonly x: number;
  readonly y: number;
  readonly hidden: boolean;
  readonly transform?: AffineMatrix2D;
  readonly appearance?: CadPaintPatch;
}

interface IndexedPath {
  readonly shape: SourceScenePath;
  readonly order: number;
  readonly bounds: SceneRect;
}

export interface NativePathEntity extends IndexedPath {
  readonly renderShape: SourceScenePath;
  readonly dx: number;
  readonly dy: number;
}

interface PreparedPathScene {
  get(id: string): NativePathEntity | undefined;
  query(rect: SceneRect, layer?: string): NativePathEntity[];
}

interface Node<T extends IndexedPath=IndexedPath> {
  bounds: SceneRect;
  left?: Node<T>;
  right?: Node<T>;
  entries?: T[];
}

function union(a: SceneRect, b: SceneRect): SceneRect {
  const x = Math.min(a.x,b.x), y = Math.min(a.y,b.y);
  return { x,y,width:Math.max(a.x+a.width,b.x+b.width)-x,
    height:Math.max(a.y+a.height,b.y+b.height)-y };
}

// A partial arc may not contain its own center in its paint envelope.
function withSnapCenter(shape:SourceScenePath,bounds:SceneRect):SceneRect {
  const p=shape.analytic?.center;
  return p?union(bounds,{x:p.x,y:p.y,width:0,height:0}):bounds;
}

const LEAF_SIZE = 16;
const finiteBounds = (b:SceneRect) => [b.x,b.y,b.width,b.height,b.x+b.width,b.y+b.height].every(Number.isFinite) && b.width>=0 && b.height>=0;


function build<T extends IndexedPath>(entries: T[]): Node<T> | undefined {
  if (!entries.length) return undefined;
  let bounds = entries[0].bounds;
  for (let i=1;i<entries.length;i++) bounds = union(bounds,entries[i].bounds);
  if (entries.length <= LEAF_SIZE) return { bounds,entries };
  const horizontal = bounds.width >= bounds.height;
  const center = (e: IndexedPath) => horizontal
    ? e.bounds.x + e.bounds.width/2 : e.bounds.y + e.bounds.height/2;
  entries.sort((a,b) => center(a)-center(b) || a.order-b.order);
  const mid = entries.length >>> 1;
  return { bounds,left:build(entries.slice(0,mid)),right:build(entries.slice(mid)) };
}

function visit<T extends IndexedPath>(node: Node<T> | undefined, rect: SceneRect, result: T[]): void {
  if (!node || !sceneIntersects(rect,node.bounds)) return;
  if (node.entries) {
    for (const entry of node.entries) if (sceneIntersects(rect,entry.bounds)) result.push(entry);
  } else {
    visit(node.left,rect,result);
    visit(node.right,rect,result);
  }
}

function translated(entry: IndexedPath, dx=0, dy=0, renderShape=entry.shape): NativePathEntity {
  const bounds=renderShape===entry.shape?entry.bounds:withSnapCenter(renderShape,renderShape.bounds);
  return { ...entry,renderShape,dx,dy,bounds:{ ...bounds,x:bounds.x+dx,y:bounds.y+dy } };
}

/**
 * Native path scene for the current source revision. The existing document edit
 * store remains the writer; the immutable source index is a derived cache.
 * Changed placements are queried separately so moving outside an old bound
 * never causes a stale spatial-index result. Original paint order is retained.
 */
export class NativePathScene {
  private readonly root: Node | undefined;
  private readonly byId: ReadonlyMap<string,IndexedPath>;
  private readonly sourceEntries: readonly IndexedPath[];
  private readonly originalEntities = new WeakMap<IndexedPath,NativePathEntity>();
  private readonly transformed = new WeakMap<PathPlacement, {source:SourceScenePath; transform:AffineMatrix2D; appearanceKey:string; rendered:SourceScenePath}>();

  constructor(paths: readonly SourceScenePath[]) {
    const entries = paths.map((shape,order): IndexedPath => {
      const geometry = pathGeometryBounds(shape);
      const painted = pathPaintBounds(shape, geometry);
      // Retain the legacy interaction cushion, but use true cubic extrema
      // rather than the entire control polygon for viewport and hit queries.
      const cushioned = geometry && expandBounds(geometry,Math.max(.5,shape.strokeWidth*2));
      return { shape,order,bounds:withSnapCenter(shape,painted && cushioned ? union(painted,cushioned) : shape.bounds) };
    });
    this.byId = new Map(entries.map(entry => [entry.shape.id,entry]));
    this.sourceEntries = entries.filter(entry=>finiteBounds(entry.bounds));
    // A malformed record must not poison the bounds of the entire tree.
    // All original objects remain addressable by ID.
    try { this.root = build([...this.sourceEntries]); } catch { this.root = undefined; }
  }

  private placed(entry:IndexedPath,edit?:PathPlacement):NativePathEntity {
    if(!edit?.appearance&&!edit?.transform&&!(edit?.x||edit?.y)){
      let entity=this.originalEntities.get(entry);
      if(!entity){entity=translated(entry);this.originalEntities.set(entry,entity);}
      return entity;
    }
    if (!edit?.transform) return translated(entry,edit?.x,edit?.y,withCadPaint(entry.shape,edit?.appearance));
    const transform = edit.transform, appearanceKey=JSON.stringify(edit.appearance??null);
    let cached=this.transformed.get(edit);
    if (cached?.source!==entry.shape || cached.appearanceKey!==appearanceKey || !cached.transform.every((v,i) => v===transform[i])) {
      const painted=withCadPaint(entry.shape,edit.appearance);
      cached={source:entry.shape,transform:[...transform],appearanceKey,rendered:transformNativePath(painted,transform)};
      this.transformed.set(edit,cached);
    }
    return translated(entry,edit.x,edit.y,cached.rendered);
  }

  get(id: string, placements: ReadonlyMap<string,PathPlacement>): NativePathEntity | undefined {
    const entry = this.byId.get(id), edit = placements.get(id);
    return entry && !edit?.hidden ? this.placed(entry,edit) : undefined;
  }

  /** Build a coherent scene snapshot for a render, reused for paint, hit testing, and snapping. */
  preparePlacements(placements: ReadonlyMap<string,PathPlacement>): PreparedPathScene {
    const entries: NativePathEntity[] = [];
    const overrides = new Map<string,NativePathEntity | undefined>();
    for (const [id,edit] of placements) {
      const entry = this.byId.get(id);
      if (!entry || (!edit.hidden && !edit.transform && !edit.x && !edit.y && !edit.appearance)) continue;
      const entity = edit.hidden ? undefined : this.placed(entry,edit);
      overrides.set(id,entity);
      if (entity) entries.push(entity);
    }
    const validEntries=entries.filter(entry=>finiteBounds(entry.bounds));
    let root:Node<NativePathEntity>|undefined;
    try { root=build([...validEntries]); } catch { root=undefined; }
    return {
      get: (id) => {
        if (overrides.has(id)) return overrides.get(id);
        const entry = this.byId.get(id);
        return entry && this.placed(entry);
      },
      query: (rect,layer) => this.queryPrepared(rect,root,validEntries,overrides,layer),
    };
  }

  /** Reads the current edits even when the caller reuses and mutates its map. */
  query(rect: SceneRect, placements: ReadonlyMap<string,PathPlacement>, layer?: string): NativePathEntity[] {
    return this.preparePlacements(placements).query(rect,layer);
  }

  private queryPrepared(rect: SceneRect, root: Node<NativePathEntity> | undefined,
    movedEntries: readonly NativePathEntity[], overrides: ReadonlyMap<string,NativePathEntity | undefined>, layer?: string): NativePathEntity[] {
    const base:IndexedPath[]=[],moved:NativePathEntity[]=[];
    if(this.root)visit(this.root,rect,base);else for(const entry of this.sourceEntries)if(sceneIntersects(rect,entry.bounds))base.push(entry);
    if(root)visit(root,rect,moved);else for(const entry of movedEntries)if(sceneIntersects(rect,entry.bounds))moved.push(entry);
    const result:NativePathEntity[]=[];
    for(const entry of base){
      if(overrides.has(entry.shape.id)||(layer&&entry.shape.layerName!==layer))continue;
      result.push(this.placed(entry));
    }
    for(const entry of moved)if(!layer||entry.shape.layerName===layer)result.push(entry);
    return result.sort((a,b)=>a.order-b.order);
  }

}
