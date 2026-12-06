import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import type { DocumentMutationOwner } from '@/core/session/mutationOwner';
import { RegionMtoReview } from './RegionMtoReview';

export type GuidedPdfMtoProps = {
  document: PDFDocumentProxy;
  page: PDFPageProxy;
  owner: DocumentMutationOwner;
  region: SourceRegion;
  onBack: () => void;
  onRedraw: () => void;
  onHandoff?: () => void;
};

export function GuidedPdfMto({ onBack, onRedraw, onHandoff, ...source }: GuidedPdfMtoProps) {
  return <RegionMtoReview {...source} onBack={onBack} onLoaded={onHandoff??onBack} onRedraw={onRedraw} independent />;
}

export default GuidedPdfMto;
