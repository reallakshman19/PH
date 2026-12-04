/** Asset verification primitives. Actual ONNX sessions and pinned manifests require model evidence. */
export interface AssetContract {
    readonly file: string;
    readonly bytes: number;
    readonly sha256: string;
}
export declare function validateAssetContract(entry: AssetContract): void;
export declare function verifyAsset(entry: AssetContract, buffer: ArrayBuffer, signal?: AbortSignal): Promise<void>;
export interface TensorContract {
    readonly name: string;
    readonly dimensions: readonly (number | null)[];
    readonly maxElements: number;
}
/** Validate float32 shape and values at the runtime boundary; null explicitly denotes a dynamic dimension. */
export declare function validateFloatTensor(contract: TensorContract, name: string, dims: readonly number[], data: Float32Array): void;
