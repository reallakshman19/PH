import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { parsePageRangeString } from '@/core/pages/pageRangeParser';

/** Select donor pages in user-specified order; all preserves the original PDF. */
export async function selectWorkflowDonorPages(bytes: Uint8Array, range?: string, signal?: AbortSignal): Promise<Uint8Array> {
  if (range === undefined || range.trim().toLowerCase() === 'all') return bytes;
  const count = await PdfEditAdapter.countPages(bytes, { signal });
  const selection = parsePageRangeString(range, count);
  if (!selection.valid || !selection.pageIndices?.length) throw new Error(selection.error ?? 'Select at least one donor page');
  return PdfEditAdapter.extractPages(bytes, selection.pageIndices, { signal, preservePageOrder: true, rebindAnnotationOwners: true });
}
