import { prepareImageTensor } from '../runtime/tensorPreparation';
import { planCurvedStrips } from '../geometry/curvedStrip';
import { decodeDbMap } from './dbPostProcess';
/** Match the configured long-side resize then nearest stride, with a one-stride minimum.
 * Keep the original explicit sizing path when no model-specific policy is supplied.
 * Never silently reduce requested resolution to fit the tensor budget.
 */
export function detectorDimensions(frame, c) {
    if (![frame.width, frame.height, c.width, c.height, c.image.maxElements].every(n => Number.isSafeInteger(n) && n > 0))
        throw Error('DB_INPUT_SIZE_INVALID');
    let width = c.width, height = c.height;
    if (c.sizing !== undefined) {
        const s = c.sizing;
        if (!s || ![s.longSide, s.stride].every(n => Number.isSafeInteger(n) && n > 0) || s.longSide < s.stride || s.longSide % s.stride !== 0)
            throw Error('DB_STRIDE_POLICY_INVALID');
        const ratio = s.longSide / Math.max(frame.width, frame.height);
        const round = (n) => Math.max(s.stride, Math.round(n * ratio / s.stride) * s.stride);
        width = round(frame.width);
        height = round(frame.height);
    }
    if (!Number.isSafeInteger(width * height * 3) || width * height * 3 > c.image.maxElements)
        throw Error('DB_INPUT_TENSOR_BUDGET');
    return { width, height };
}
/** One explicitly configured, unpadded full-frame resize. Tiling is a separate qualified stage. */
export async function detectText(runtime, frame, c, ctx) {
    ctx.checkpoint();
    const size = detectorDimensions(frame, c);
    const input = prepareImageTensor(frame, size.width, size.height, size.width, size.height, c.image, ctx.signal);
    const result = await runtime.infer(c.modelId, input, ctx.signal);
    ctx.checkpoint();
    const [b, ch, h, w] = result.dims;
    if (result.dims.length !== 4 || b !== 1 || ch !== 1)
        throw Error('DB_OUTPUT_SHAPE');
    const columns = [];
    const detections = decodeDbMap({ width: w, height: h, data: result.data }, c.policy, ctx.signal, c.stripPolicy ? e => columns.push(e) : undefined);
    const plans = new Map(c.stripPolicy ? planCurvedStrips(columns, w, h, c.stripPolicy, ctx.signal).map(d => [d.id, d.plan]) : []);
    return detections.map(d => ({ ...d, ...(plans.get(d.id) ? { stripPlan: plans.get(d.id) } : {}), quad: d.quad.map(([x, y]) => [x * frame.width / w, y * frame.height / h]) }));
}
