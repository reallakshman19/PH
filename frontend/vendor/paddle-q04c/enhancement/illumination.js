/** Geometry-preserving background normalization. Upper luminance quantile rejects dark ink. */
export function normalizeIllumination(frame, p, ctx) {
    const { width: w, height: h, rgba } = frame;
    const s = p.tileSize;
    if (!Number.isSafeInteger(s) || s < 16 || s > 512 || !Number.isFinite(p.maxGain) || p.maxGain < 1 || p.maxGain > 3 || !Number.isFinite(p.strength) || p.strength < 0 || p.strength > 1 || rgba.length !== w * h * 4)
        throw Error('ILLUMINATION_POLICY');
    const nx = Math.ceil(w / s), ny = Math.ceil(h / s), bg = new Float32Array(nx * ny);
    for (let y = 0; y < ny; y++) {
        ctx.checkpoint();
        for (let x = 0; x < nx; x++) {
            const hist = new Uint32Array(256);
            let n = 0;
            for (let j = y * s; j < Math.min(h, (y + 1) * s); j++)
                for (let i = x * s; i < Math.min(w, (x + 1) * s); i++) {
                    const k = (j * w + i) * 4;
                    hist[Math.round(.299 * rgba[k] + .587 * rgba[k + 1] + .114 * rgba[k + 2])]++;
                    n++;
                }
            let a = 0, v = 0;
            while (v < 255 && (a += hist[v]) < n * .85)
                v++;
            bg[y * nx + x] = Math.max(1, v);
        }
    }
    const out = new Uint8ClampedArray(rgba);
    for (let y = 0; y < h; y++) {
        ctx.checkpoint();
        const yy = Math.max(0, Math.min(ny - 1, (y + .5) / s - .5)), j = Math.floor(yy), fy = yy - j;
        for (let x = 0; x < w; x++) {
            const xx = Math.max(0, Math.min(nx - 1, (x + .5) / s - .5)), i = Math.floor(xx), fx = xx - i;
            const a = bg[j * nx + i] * (1 - fx) + bg[j * nx + Math.min(i + 1, nx - 1)] * fx, b = bg[Math.min(j + 1, ny - 1) * nx + i] * (1 - fx) + bg[Math.min(j + 1, ny - 1) * nx + Math.min(i + 1, nx - 1)] * fx;
            const gain = 1 + p.strength * (Math.min(p.maxGain, 255 / (a * (1 - fy) + b * fy)) - 1);
            const k = (y * w + x) * 4;
            for (let c = 0; c < 3; c++)
                out[k + c] = rgba[k + c] * gain;
        }
    }
    return { ...frame, rgba: out };
}
