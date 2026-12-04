import { type RgbaImage } from '../geometry/cropSampler';
import type { FloatTensor } from './onnxSessionManager';
export interface ImageTensorSpec {
    readonly name: string;
    readonly channelOrder: 'RGB' | 'BGR';
    readonly scale: number;
    readonly mean: readonly [number, number, number];
    readonly std: readonly [number, number, number];
    readonly pad: readonly [number, number, number];
    readonly maxElements: number;
}
/** Explicit resize into top-left content, pad in normalized space; no guessed model constants. */
export declare function prepareImageTensor(image: RgbaImage, width: number, height: number, contentWidth: number, contentHeight: number, spec: ImageTensorSpec, signal?: AbortSignal): FloatTensor;
