import { type AssetContract } from './modelIntegrity';
import type { VerifiedAssetLoader } from './onnxSessionManager';
import type { CtcContract } from '../recognition/ctcDecoder';
export interface VocabularySpec {
    asset: AssetContract;
    format: 'json-array' | 'newline';
    classes: number;
    blankIndex: number;
    spaceIndex?: number;
    domain: 'logits' | 'probabilities';
}
/** Dictionary contains only regular classes; inserted blank/space positions are explicitly qualified from the actual model. */
export declare function loadVerifiedVocabulary(spec: VocabularySpec, load: VerifiedAssetLoader, signal?: AbortSignal): Promise<CtcContract>;
