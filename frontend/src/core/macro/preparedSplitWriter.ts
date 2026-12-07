import type {WriterElementV2} from '@/core/writer-v2/types';
import type {PageGraph,PageNode} from '@/core/pages/types';
import {rebindWriterElementsByPageIndex} from '@/core/writer-v2/writerPageAnchor';

/** The live source is authoritative for identity and assets. Prepared content
 * may shrink an existing flowing object but cannot introduce unrelated IDs. */
export function bindPreparedSplitWriter(prepared:readonly WriterElementV2[],original:readonly WriterElementV2[],graph:PageGraph<PageNode>,documentKey:string):WriterElementV2[]{
  const source=new Map(original.map(element=>[element.id,element])),seen=new Set<string>();
  for(const element of prepared){
    const prior=source.get(element.id);
    if(!prior||seen.has(element.id)||prior.type!==element.type||element.documentFingerprint!==documentKey||!graph.pages[element.pageIndex]
      ||element.pdfFlowSlots?.some(slot=>!graph.pages[slot.pageIndex]))throw Error('Prepared Split Writer ownership is inconsistent; retain separate editable outputs.');
    seen.add(element.id);
    if((element.assetIds??[]).some(id=>!(prior.assetIds??[]).includes(id))||(element.imageAssetId&&element.imageAssetId!==prior.imageAssetId))throw Error('Prepared Split introduced an unrelated Writer asset.');
  }
  return rebindWriterElementsByPageIndex(prepared,graph);
}
