import { createAssetLoader, createOrtSessionFactory, OnnxSessionManager } from '../runtime/onnxSessionManager';
import { loadVerifiedVocabulary } from '../runtime/verifiedVocabulary';
import { createWorkerHandler } from './workerHost';
/** Real module worker calls this with the installed ORT Web import and Vite-resolved WASM assets. */
export function installNeuralWorker(scope, ort, assetRoot, wasmUrl, mjsUrl, configuration) {
    const config = structuredClone(configuration);
    for (const url of [assetRoot, wasmUrl, mjsUrl])
        if (url.origin !== scope.location.origin || url.username || url.password || !['https:', 'http:'].includes(url.protocol))
            throw Error('WORKER_ASSET_ORIGIN');
    // Conservative static deployment: no cross-origin isolation assumption.
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = { wasm: wasmUrl.href, mjs: mjsUrl.href };
    const load = createAssetLoader(assetRoot, scope.location.origin, config.maxAssetBytes);
    let initializing;
    let initializingJob = false;
    scope.addEventListener('message', event => {
        const request = event.data;
        if (!request || request.kind !== 'recognize' || !Number.isSafeInteger(request.id) || request.id < 1)
            return;
        if (initializingJob) {
            scope.postMessage({ kind: 'error', id: request.id, message: 'WORKER_BUSY' });
            return;
        }
        initializingJob = true;
        initializing ??= (async () => { const ctc = await loadVerifiedVocabulary(config.vocabulary, load); const runtime = new OnnxSessionManager(config.models, load, createOrtSessionFactory(ort)); return createWorkerHandler(runtime, { ...config.pipeline, recognizer: { ...config.pipeline.recognizer, ctc } }, reply => scope.postMessage(reply)); })();
        void initializing.then(handler => { handler(event); }, error => { initializing = undefined; scope.postMessage({ kind: 'error', id: request.id, message: error instanceof Error ? error.message : 'WORKER_INIT_FAILED' }); }).finally(() => { initializingJob = false; });
    });
}
