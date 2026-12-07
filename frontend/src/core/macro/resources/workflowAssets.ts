import {isOutputReference} from './outputBindings';
import { openDB, type DBSchema } from 'idb';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import type { MacroRecipe, MacroStep } from '../types';

export interface WorkflowAsset {
  id: string;
  name: string;
  kind: 'pdf' | 'image' | 'csv' | 'binary';
  bytes: Uint8Array;
  pageCount?: number;
}
interface WorkflowAssetDb extends DBSchema {
  assets: { key: string; value: WorkflowAsset };
}
export interface WorkflowAssetRepository {
  put(asset: WorkflowAsset): Promise<void>;
  get(id: string): Promise<WorkflowAsset | undefined>;
}
// Input assets have independent lifetimes from output receipts and Writer-owned
// images. Do not store them in or change those existing databases.
export function createWorkflowAssetRepository(dbName = 'pdfhub-workflow-input-assets-v1'): WorkflowAssetRepository {
  const open = () => openDB<WorkflowAssetDb>(dbName, 1, {
    upgrade(db) { db.createObjectStore('assets', { keyPath: 'id' }); },
  });
  return {
    async put(asset) {
      const db = await open();
      try { await db.put('assets', asset); } finally { db.close(); }
    },
    async get(id) {
      const db = await open();
      try { return await db.get('assets', id); } finally { db.close(); }
    },
  };
}
const repository = createWorkflowAssetRepository();
const prefix = /^workflow-asset:(sha256:[a-f0-9]{64}):([^:]*):[a-f0-9-]+$/i;
export function assetKey(ref: string): string | undefined { return prefix.exec(ref)?.[1]; }
export function workflowResourceLabel(ref: string): string {
  if(isOutputReference(ref))return 'Workflow output: '+ref.slice('workflow-output:'.length);
  const encoded = prefix.exec(ref)?.[2];
  if (encoded === undefined) return ref;
  try { return decodeURIComponent(encoded); } catch { return ref; }
}
export async function persistWorkflowAsset(
  asset: Omit<WorkflowAsset, 'id'>,
  repo: WorkflowAssetRepository = repository,
): Promise<string> {
  const id = await FileAdapter.hashBytes(asset.bytes);
  await repo.put({ ...asset, id, bytes: Uint8Array.from(asset.bytes) });
  return 'workflow-asset:' + id + ':' + encodeURIComponent(asset.name) + ':' + crypto.randomUUID();
}
export function workflowResourceIds(recipe: MacroRecipe,includeDisabled=true): string[] {
  const ids = new Set<string>();
  function visit(steps: MacroStep[]) {
    for (const step of steps) {
      if(!includeDisabled&&step.enabled===false)continue;
      if (step.op === 'conditional') {
        visit(step.then ?? []);
        visit(step.else ?? []);
      } else if (step.op === 'merge_files') {
        for (const id of step.donorFileIds ?? []) if (typeof id === 'string') ids.add(id);
      } else if (step.op === 'place_isonote_batch' && step.findTag?.source === 'resource' && step.findTag.resourceId) {
        ids.add(step.findTag.resourceId);
      } else if ('donorFileId' in step && typeof step.donorFileId === 'string') ids.add(step.donorFileId);
    }
  }
  visit(recipe.steps);
  return [...ids];
}
/** Run-scoped bindings override saved resources. Missing assets are left
 * unbound, so the production operation can warn and continue. */
export async function resolveWorkflowResources(
  recipe: MacroRecipe,
  explicit: Record<string, Uint8Array> = {},
  repo: WorkflowAssetRepository = repository,
  includeDisabled = false,
): Promise<{ files: Record<string, Uint8Array>; warnings: string[] }> {
  const files = Object.assign(Object.create(null) as Record<string, Uint8Array>, explicit);
  const warnings: string[] = [];
  const cache = new Map<string, WorkflowAsset | undefined>();
  for (const ref of workflowResourceIds(recipe,includeDisabled)) {
    const key = assetKey(ref);
    if (!key || files[ref] instanceof Uint8Array) continue;
    try {
      if (!cache.has(key)) cache.set(key, await repo.get(key));
      const asset = cache.get(key);
      if (!asset || await FileAdapter.hashBytes(asset.bytes) !== key) {
        warnings.push('Saved resource unavailable or changed: ' + workflowResourceLabel(ref));
      } else files[ref] = asset.bytes;
    } catch (error) {
      warnings.push('Cannot load saved resource ' + workflowResourceLabel(ref) + ': ' + String(error));
    }
  }
  return { files, warnings };
}
export async function loadWorkflowAsset(ref: string, repo: WorkflowAssetRepository = repository): Promise<WorkflowAsset | undefined> {
  const key = assetKey(ref);
  if (!key) return undefined;
  const asset = await repo.get(key);
  if (!asset || await FileAdapter.hashBytes(asset.bytes) !== key) return undefined;
  return asset;
}
