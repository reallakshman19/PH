import type { RasterPage } from '../contracts/pipelineTypes';
import { type ReviewBundle, type ReviewPage } from './resultAssembler';
import { type PageGeometry } from './pdfGeometry';
/** Check semantic relations independently of the assembler, then check exact raw-to-projection correspondence. */
export declare function validateReviewBundle(bundle: ReviewBundle, input: RasterPage, g: PageGeometry): void;
export declare function validateReviewPageSet(pages: readonly ReviewPage[], requested: readonly number[]): void;
/** No unqualified output can be promoted by the review adapter. Production promotion requires new audited code. */
export declare function assertReviewExportAllowed(_bundle: ReviewBundle): never;
