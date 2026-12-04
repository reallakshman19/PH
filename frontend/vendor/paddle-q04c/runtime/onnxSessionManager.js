import { validateAssetContract, verifyAsset, validateFloatTensor } from './modelIntegrity';
/** Same-origin, bounded streaming fetch. The digest is checked again by the manager. */
export function createAssetLoader(root, origin, maxBytes, fetcher = fetch) {
    if (root.origin !== origin || !['https:', 'http:'].includes(root.protocol) || !root.pathname.endsWith('/') || root.username || root.password || root.search || root.hash || !Number.isSafeInteger(maxBytes) || maxBytes <= 0)
        throw Error('ASSET_ROOT_INVALID');
    const base = root.href;
    return async (entry, signal) => {
        validateAssetContract(entry);
        signal?.throwIfAborted();
        if (entry.bytes > maxBytes)
            throw Error('ASSET_BUDGET_EXCEEDED');
        const url = new URL(entry.file, base);
        if (url.origin !== origin || url.href !== base + entry.file)
            throw Error('ASSET_URL_INVALID');
        const response = await fetcher(url, { mode: 'same-origin', redirect: 'error', credentials: 'same-origin', signal });
        if (!response.ok || response.redirected || (response.url && response.url !== url.href) || !response.body)
            throw Error('ASSET_FETCH_FAILED');
        const reader = response.body.getReader();
        const buffer = new Uint8Array(entry.bytes);
        let offset = 0;
        try {
            while (true) {
                signal?.throwIfAborted();
                const { done, value } = await reader.read();
                if (done)
                    break;
                if (offset + value.length > buffer.length)
                    throw Error('ASSET_LENGTH_MISMATCH');
                buffer.set(value, offset);
                offset += value.length;
            }
            if (offset !== buffer.length)
                throw Error('ASSET_LENGTH_MISMATCH');
        }
        catch (e) {
            await reader.cancel().catch(() => undefined);
            throw e;
        }
        finally {
            reader.releaseLock();
        }
        await verifyAsset(entry, buffer.buffer, signal);
        return buffer.buffer;
    };
}
/** A single owner (one worker) serializes inference; no session reuse after failed initialization. */
export class OnnxSessionManager {
    load;
    create;
    specs;
    sessions = new Map();
    busy = false;
    closed = false;
    constructor(specs, load, create) {
        this.load = load;
        this.create = create;
        this.specs = new Map();
        for (const spec of specs) {
            if (!spec.id || this.specs.has(spec.id))
                throw Error('MODEL_ID_INVALID');
            validateAssetContract(spec.asset);
            this.specs.set(spec.id, structuredClone(spec));
        }
        if (!this.specs.size)
            throw Error('MODEL_MANIFEST_EMPTY');
    }
    async infer(id, input, signal) {
        if (this.closed)
            throw Error('MODEL_RUNTIME_CLOSED');
        if (this.busy)
            throw Error('MODEL_RUNTIME_BUSY');
        signal?.throwIfAborted();
        const spec = this.specs.get(id);
        if (!spec)
            throw Error('MODEL_UNKNOWN');
        validateFloatTensor(spec.input, input.name, input.dims, input.data);
        this.busy = true;
        // Take ownership of input before asynchronous model loading.
        const owned = { name: input.name, dims: [...input.dims], data: input.data.slice() };
        try {
            let session = this.sessions.get(id);
            if (!session) {
                const bytes = (await this.load(spec.asset, signal)).slice(0);
                await verifyAsset(spec.asset, bytes, signal);
                session = await this.create(bytes);
                try {
                    signal?.throwIfAborted();
                    if (session.inputNames.length !== 1 || session.outputNames.length !== 1 || session.inputNames[0] !== spec.input.name || session.outputNames[0] !== spec.output.name)
                        throw Error('MODEL_IO_NAMES_MISMATCH');
                    this.sessions.set(id, session);
                }
                catch (e) {
                    try {
                        await session.release();
                    }
                    catch (cleanup) {
                        throw new AggregateError([e, cleanup], 'MODEL_INIT_RELEASE_FAILED');
                    }
                    throw e;
                }
            }
            try {
                signal?.throwIfAborted();
                const output = await session.run(owned, spec.output.name);
                signal?.throwIfAborted();
                validateFloatTensor(spec.output, output.name, output.dims, output.data);
                return { name: output.name, dims: [...output.dims], data: output.data.slice() };
            }
            catch (e) {
                this.sessions.delete(id);
                try {
                    await session.release();
                }
                catch (cleanup) {
                    throw new AggregateError([e, cleanup], 'MODEL_INFERENCE_RELEASE_FAILED');
                }
                throw e;
            }
        }
        finally {
            this.busy = false;
        }
    }
    async dispose() { if (this.busy)
        throw Error('MODEL_RUNTIME_BUSY'); this.closed = true; const sessions = [...this.sessions.values()]; this.sessions.clear(); const outcomes = await Promise.allSettled(sessions.map(s => s.release())); const errors = outcomes.filter(r => r.status === 'rejected'); if (errors.length)
        throw new AggregateError(errors.map(r => r.reason), 'MODEL_RELEASE_FAILED'); }
}
export function createOrtSessionFactory(ort) {
    return async (bytes) => {
        const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
        return {
            inputNames: session.inputNames, outputNames: session.outputNames,
            async run(input, outputName) {
                const tensor = new ort.Tensor('float32', input.data, [...input.dims]);
                let outputs;
                try {
                    outputs = await session.run({ [input.name]: tensor });
                    const out = outputs[outputName];
                    if (!out || !(out.data instanceof Float32Array))
                        throw Error('MODEL_OUTPUT_TYPE_INVALID');
                    return { name: outputName, dims: [...out.dims], data: out.data.slice() };
                }
                finally {
                    try {
                        if (outputs)
                            for (const t of new Set(Object.values(outputs)))
                                t.dispose();
                    }
                    finally {
                        tensor.dispose();
                    }
                }
            }, release: () => session.release(),
        };
    };
}
