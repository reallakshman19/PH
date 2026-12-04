/** Explicit model-derived contract. No vocabulary or probability-domain guessing. */
export interface CtcContract {
    readonly alphabet: readonly string[];
    readonly blankIndex: number;
    readonly domain: 'logits' | 'probabilities';
}
export interface CtcEmission {
    readonly index: number;
    readonly text: string;
    readonly startFrame: number;
    readonly endFrameExclusive: number;
    /** Geometric mean of selected per-frame scores; not calibrated probability of correctness. */
    readonly score: number;
}
export interface CtcResult {
    text: string;
    emissions: readonly CtcEmission[];
    validFrames: number;
}
export declare function decodeCtc(data: Float32Array, shape: readonly [number, number], validFrames: number, contract: CtcContract): CtcResult;
