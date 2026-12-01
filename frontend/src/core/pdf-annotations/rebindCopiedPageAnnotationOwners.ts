type PDFPage = import('pdf-lib').PDFPage;

/** pdf-lib copies /Annots but a copied annotation's /P can refer to a detached old page. */
export function rebindCopiedPageAnnotationOwners(sheet: PDFPage, lib: typeof import('pdf-lib')): void {
  const annotations = sheet.node.Annots();
  if (!annotations) return;
  for (let i = 0; i < annotations.size(); i++) {
    const annotation = annotations.lookup(i);
    if (!(annotation instanceof lib.PDFDict)) {
      throw new Error('A copied annotation does not have a verifiable page owner.');
    }
    annotation.set(lib.PDFName.of('P'), sheet.ref);
  }
}
