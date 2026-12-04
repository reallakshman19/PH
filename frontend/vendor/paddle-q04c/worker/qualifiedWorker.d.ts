import { type ModelSpec, type OrtModule } from '../runtime/onnxSessionManager';
import { type VocabularySpec } from '../runtime/verifiedVocabulary';
import type { NeuralPipelineConfig } from '../pipeline/neuralRasterPipeline';
import type { WorkerRequest, WorkerReply } from './workerClient';
/** Supplied only from a pinned, reviewed build-time manifest, never inferred from OCR results. */
export interface WorkerModelConfiguration {
    readonly models: readonly ModelSpec[];
    readonly vocabulary: VocabularySpec;
    readonly pipeline: Omit<NeuralPipelineConfig, 'recognizer'> & {
        recognizer: Omit<NeuralPipelineConfig['recognizer'], 'ctc'>;
    };
    readonly maxAssetBytes: number;
}
export interface WorkerOrtModule extends OrtModule {
    env: {
        wasm: {
            numThreads: number;
            wasmPaths: {
                wasm: string;
                mjs: string;
            };
        };
    };
}
export interface NeuralWorkerScope {
    readonly location: {
        origin: string;
        href: string;
    };
    postMessage(reply: WorkerReply): void;
    addEventListener(type: 'message', listener: (event: MessageEvent<WorkerRequest>) => void): void;
}
/** Real module worker calls this with the installed ORT Web import and Vite-resolved WASM assets. */
export declare function installNeuralWorker(scope: NeuralWorkerScope, ort: WorkerOrtModule, assetRoot: URL, wasmUrl: URL, mjsUrl: URL, configuration: WorkerModelConfiguration): void;
