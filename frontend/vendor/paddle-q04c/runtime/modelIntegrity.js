export function validateAssetContract(entry) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(entry.file) || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 || !/^[a-f0-9]{64}$/.test(entry.sha256))
        throw new Error('ASSET_INVALID_MANIFEST');
}
export async function verifyAsset(entry, buffer, signal) {
    validateAssetContract(entry);
    signal?.throwIfAborted();
    if (buffer.byteLength !== entry.bytes)
        throw new Error('ASSET_LENGTH_MISMATCH');
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
    const hash = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    signal?.throwIfAborted();
    if (hash !== entry.sha256)
        throw new Error('ASSET_DIGEST_MISMATCH');
}
/** Validate float32 shape and values at the runtime boundary; null explicitly denotes a dynamic dimension. */
export function validateFloatTensor(contract, name, dims, data) {
    if (!contract.name || name !== contract.name || !Number.isSafeInteger(contract.maxElements) || contract.maxElements <= 0 || !dims.length || dims.length !== contract.dimensions.length || !(data instanceof Float32Array))
        throw new Error('TENSOR_CONTRACT_MISMATCH');
    let size = 1;
    for (const [i, d] of dims.entries()) {
        const expected = contract.dimensions[i];
        if (!Number.isSafeInteger(d) || d <= 0 || (expected !== null && expected !== d))
            throw new Error('TENSOR_SHAPE_MISMATCH');
        size *= d;
        if (!Number.isSafeInteger(size) || size > contract.maxElements)
            throw new Error('TENSOR_BUDGET_EXCEEDED');
    }
    if (data.length !== size || !data.every(Number.isFinite))
        throw new Error('TENSOR_INVALID_VALUES');
}
