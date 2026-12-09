import type { ExistingTextContentStreamReadResult } from '@/core/existing-text/provenanceTypes';
import type { ExistingTextPageContext, ExistingTextSourceItem } from '@/core/existing-text/types';
import { listScopedNativeTextSourceItems } from '@/core/existing-text/nativeTextSourceCatalog';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { formInvocationPath, visitNativeFormScopes } from './nativeFormScopes';

/** Source-owned Form selection, using exactly the same traversal as the writer. */
export function listNativeFormTextSourceItems(
  document: import('pdf-lib').PDFDocument, lib: Awaited<ReturnType<typeof pdfLib>>,
  root: ExistingTextContentStreamReadResult, context: ExistingTextPageContext,
): ExistingTextSourceItem[] {
  if (root.pageIndex !== context.pageIndex) return [];
  const items: ExistingTextSourceItem[] = [];
  visitNativeFormScopes(document, lib, root, ({ content, program, links, clips }) => {
    items.push(...listScopedNativeTextSourceItems(content, program, context, { formPath: formInvocationPath(links) })
      .map(item => ({ ...item, nativeSelectionClips: clips.map(clip => ({ transform: [...clip.transform], box: [...clip.box] })) })));
  });
  return items;
}
