import { runNeuralRasterPage } from '../pipeline/neuralRasterPipeline';
/** Call once from the real module-worker entrypoint after verified manifest and ORT setup. */
export function createWorkerHandler(runtime, config, post) {
    let busy = false;
    const frozen = structuredClone(config);
    return event => { const request = event.data; if (!request || request.kind !== 'recognize' || !Number.isSafeInteger(request.id) || request.id < 1)
        return; if (busy) {
        post({ kind: 'error', id: request.id, message: 'WORKER_BUSY' });
        return;
    } busy = true; void runNeuralRasterPage(request.page, runtime, frozen).then(result => { post({ kind: 'result', id: request.id, result }); }, error => { post({ kind: 'error', id: request.id, message: error instanceof Error ? error.message : 'WORKER_FAILED' }); }).finally(() => { busy = false; }); };
}
