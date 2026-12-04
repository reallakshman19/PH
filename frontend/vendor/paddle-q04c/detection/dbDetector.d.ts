import type { RasterFrame, Detection, StageContext } from '../contracts/pipelineTypes';
import { type ImageTensorSpec } from '../runtime/tensorPreparation';
import type { OnnxSessionManager } from '../runtime/onnxSessionManager';
import { type StripPolicy } from '../geometry/curvedStrip';
import { type DbPolicy } from './dbPostProcess';
export interface DetectorSizing {
    readonly longSide: number;
    readonly stride: number;
}
export interface DetectorConfig {
    modelId: string;
    image: ImageTensorSpec;
    width: number;
    height: number;
    policy: DbPolicy; /** Opt-in, model-qualified aspect-preserving stride rounding. */
    sizing?: DetectorSizing;
    stripPolicy?: StripPolicy;
}
/** Match the configured long-side resize then nearest stride, with a one-stride minimum.
 * Keep the original explicit sizing path when no model-specific policy is supplied.
 * Never silently reduce requested resolution to fit the tensor budget.
 */
export declare function detectorDimensions(frame: Pick<RasterFrame, 'width' | 'height'>, c: DetectorConfig): {
    width: number;
    height: number;
};
/** One explicitly configured, unpadded full-frame resize. Tiling is a separate qualified stage. */
export declare function detectText(runtime: OnnxSessionManager, frame: RasterFrame, c: DetectorConfig, ctx: StageContext): Promise<Detection[]>;
