import { validateNeuralEvidence } from '../pipeline/neuralRasterPipeline';
/** Single in-flight job. Hard timeout/cancel kills worker and rejects late responses. */
export class NeuralWorkerClient {
    createWorker;
    worker;
    active = false;
    closed = false;
    generation = 0;
    cancelActive;
    constructor(createWorker) {
        this.createWorker = createWorker;
    }
    recognize(page, timeoutMs, signal) {
        if (this.closed)
            return Promise.reject(Error('WORKER_CLOSED'));
        if (this.active)
            return Promise.reject(Error('WORKER_BUSY'));
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647)
            return Promise.reject(Error('WORKER_TIMEOUT_INVALID'));
        if (signal?.aborted)
            return Promise.reject(Error('CANCELLED'));
        let worker;
        try {
            worker = this.worker ??= this.createWorker();
        }
        catch (e) {
            return Promise.reject(e);
        }
        this.active = true;
        const id = ++this.generation;
        return new Promise((resolve, reject) => {
            let settled = false;
            const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); worker.removeEventListener('message', message); worker.removeEventListener('error', crash); worker.removeEventListener('messageerror', crash); this.active = false; this.cancelActive = undefined; };
            const fail = (e) => { if (settled)
                return; settled = true; cleanup(); this.worker = undefined; worker.terminate(); reject(e); };
            const abort = () => fail(Error('CANCELLED'));
            const crash = () => fail(Error('WORKER_CRASH'));
            const message = (event) => { const reply = event.data; if (settled)
                return; if (!reply || reply.id !== id) {
                fail(Error('WORKER_PROTOCOL_ID'));
                return;
            } if (reply.kind === 'error') {
                fail(Error(reply.message || 'WORKER_ERROR'));
                return;
            } if (reply.kind !== 'result' || !reply.result || reply.result.documentFingerprint !== page.documentFingerprint || reply.result.pageIndex !== page.pageIndex || reply.result.rasterWidth !== page.rasterWidth || reply.result.rasterHeight !== page.rasterHeight) {
                fail(Error('WORKER_RESULT_IDENTITY'));
                return;
            } try {
                validateNeuralEvidence(reply.result, page);
            }
            catch (e) {
                fail(e);
                return;
            } if (signal?.aborted) {
                abort();
                return;
            } settled = true; cleanup(); resolve(reply.result); };
            const timer = setTimeout(() => fail(Error('WORKER_TIMEOUT')), timeoutMs);
            this.cancelActive = abort;
            worker.addEventListener('message', message);
            worker.addEventListener('error', crash);
            worker.addEventListener('messageerror', crash);
            signal?.addEventListener('abort', abort, { once: true });
            if (signal?.aborted) {
                abort();
                return;
            }
            try {
                const bytes = page.imageBytes.slice();
                const request = { kind: 'recognize', id, page: { ...page, imageBytes: bytes } };
                worker.postMessage(request, [bytes.buffer]);
            }
            catch (e) {
                fail(e);
            }
        });
    }
    close() { this.closed = true; if (this.cancelActive)
        this.cancelActive();
    else {
        this.worker?.terminate();
        this.worker = undefined;
    } }
}
