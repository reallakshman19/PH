import { type AssetContract, type TensorContract } from './modelIntegrity';
export interface FloatTensor {
    readonly name: string;
    readonly dims: readonly number[];
    readonly data: Float32Array;
}
export interface ModelSpec {
    readonly id: string;
    readonly asset: AssetContract;
    readonly input: TensorContract;
    readonly output: TensorContract;
}
/** Narrow port for ONNX Runtime Web. Test doubles belong only in tests. */
export interface ModelSession {
    readonly inputNames: readonly string[];
    readonly outputNames: readonly string[];
    run(input: FloatTensor, outputName: string): Promise<FloatTensor>;
    release(): Promise<void>;
}
export type SessionFactory = (verifiedModel: ArrayBuffer) => Promise<ModelSession>;
export type VerifiedAssetLoader = (entry: AssetContract, signal?: AbortSignal) => Promise<ArrayBuffer>;
/** Same-origin, bounded streaming fetch. The digest is checked again by the manager. */
export declare function createAssetLoader(root: URL, origin: string, maxBytes: number, fetcher?: typeof fetch): VerifiedAssetLoader;
/** A single owner (one worker) serializes inference; no session reuse after failed initialization. */
export declare class OnnxSessionManager {
    private readonly load;
    private readonly create;
    private readonly specs;
    private readonly sessions;
    private busy;
    private closed;
    constructor(specs: readonly ModelSpec[], load: VerifiedAssetLoader, create: SessionFactory);
    infer(id: string, input: FloatTensor, signal?: AbortSignal): Promise<FloatTensor>;
    dispose(): Promise<void>;
}
/** Structural subset of ORT Web, supplied by the worker's actual onnxruntime-web/wasm import. */
export interface OrtTensor {
    readonly dims: readonly number[];
    readonly data: unknown;
    dispose(): void;
}
export interface OrtSession {
    readonly inputNames: readonly string[];
    readonly outputNames: readonly string[];
    run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
    release(): Promise<void>;
}
export interface OrtModule {
    readonly Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => OrtTensor;
    readonly InferenceSession: {
        create(bytes: ArrayBuffer, options: {
            executionProviders: string[];
        }): Promise<OrtSession>;
    };
}
export declare function createOrtSessionFactory(ort: OrtModule): SessionFactory;
