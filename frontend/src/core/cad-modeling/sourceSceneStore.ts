import { create } from 'zustand';
import type { SourceScene } from '@/core/cad-geometry/sourceScene';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';

import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import type { CadContent } from '@/core/engineering-canvas/cadContent';
import type { AffineMatrix2D } from '@/core/cad-geometry/types';
import type { CadSheet } from '@/core/engineering-canvas/standaloneDocument';

export interface SourceScenePreview {
  standalone?: CadSheet;
  /** Saved source region identity and original coordinate basis. */
  sourceRegion?: SourceRegion;
  viewportTransform?: AffineMatrix2D;
  nativeContent?: readonly CadContent[];
  fullPageReference?: boolean;
  id: string;
  scene: SourceScene;
  reference: ImageData;
  owner: DocumentMutationOwner;
  layer?: string;
  /** Source Regions picks its page without changing normal PDF navigation. */
  independentPage?: boolean;
  verifiedPathHashes: ReadonlyMap<string, string>;
  withheldEdits: number;
}

export const useSourceSceneStore = create<{ preview: SourceScenePreview | null }>(() => ({ preview: null }));

export function publishSourceScene(preview: SourceScenePreview): boolean {
  if (!isDocumentMutationOwnerCurrent(preview.owner)) return false;
  useSourceSceneStore.setState({ preview });
  return true;
}

export function clearSourceScene() {
  useSourceSceneStore.setState({ preview: null });
}
