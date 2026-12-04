/** Allocate weighted tracks in a fixed placement rectangle. When nominal minima
 * exceed the available space, reduce them uniformly instead of overflowing
 * adjacent PDF content. The authored weights remain unchanged. */
export function fitFrameTracks(weights: readonly (number | undefined)[], total: number, preferredMinimum: number): number[] {
  if (!weights.length) return [];
  const extent = Number.isFinite(total) ? Math.max(0, total) : 0;
  const nominal = Number.isFinite(preferredMinimum) ? Math.max(0, preferredMinimum) : 0;
  const minimum = Math.min(nominal, extent / weights.length);
  const fallback = Math.max(minimum, extent / weights.length);
  const raw = weights.map(w => typeof w === 'number' && Number.isFinite(w) && w > 0 ? Math.max(minimum, w) : fallback);
  // Normalize first so even very large imported weights cannot overflow a sum.
  const largest = raw.reduce((max, value) => Math.max(max, value), 0);
  const ratios = largest > 0 ? raw.map(w => w / largest) : raw.map(() => 1);
  const result = new Array<number>(weights.length).fill(0);
  let remaining = extent;
  let active = ratios.map((_, i) => i);
  while (active.length) {
    const sum = active.reduce((n, i) => n + ratios[i], 0);
    const share = (i: number) => sum > 0 ? remaining * (ratios[i] / sum) : remaining / active.length;
    const small = active.filter(i => share(i) < minimum - 1e-9);
    if (!small.length || small.length === active.length) {
      for (const i of active) result[i] = Math.max(0, share(i));
      break;
    }
    for (const i of small) { result[i] = minimum; remaining -= minimum; }
    const frozen = new Set(small);
    active = active.filter(i => !frozen.has(i));
  }
  // Close the frame exactly, including floating-point rounding.
  const last = result.reduce((best, v, i) => v > result[best] ? i : best, 0);
  result[last] += extent - result.reduce((a, b) => a + b, 0);
  return result;
}
