import type { RasterPage } from '../contracts/pipelineTypes';
import { type NeuralRasterEvidence } from '../pipeline/neuralRasterPipeline';
export type WorkerRequest = {
    kind: 'recognize';
    id: number;
    page: RasterPage;
};
export type WorkerReply = {
    kind: 'result';
    id: number;
    result: NeuralRasterEvidence;
} | {
    kind: 'error';
    id: number;
    message: string;
};
/** Single in-flight job. Hard timeout/cancel kills worker and rejects late responses. */
export declare class NeuralWorkerClient {
    private readonly createWorker;
    private worker;
    private active;
    private closed;
    private generation;
    private cancelActive;
    constructor(createWorker: () => Worker);
    recognize(page: RasterPage, timeoutMs: number, signal?: AbortSignal): Promise<NeuralRasterEvidence>;
    close(): void;
}
