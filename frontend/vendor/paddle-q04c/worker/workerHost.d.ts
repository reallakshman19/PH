import { type NeuralPipelineConfig } from '../pipeline/neuralRasterPipeline';
import type { OnnxSessionManager } from '../runtime/onnxSessionManager';
import type { WorkerRequest, WorkerReply } from './workerClient';
/** Call once from the real module-worker entrypoint after verified manifest and ORT setup. */
export declare function createWorkerHandler(runtime: OnnxSessionManager, config: NeuralPipelineConfig, post: (reply: WorkerReply) => void): (event: MessageEvent<WorkerRequest>) => void;
