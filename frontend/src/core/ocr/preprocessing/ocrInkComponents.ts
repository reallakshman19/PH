export interface InkBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function visitOcrInkComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  visit: (bounds: InkBounds, points: Int32Array, size: number) => void,
): void {
  const component = new Int32Array(mask.length);
  for (let seed = 0; seed < mask.length; seed += 1) {
    if (!mask[seed]) continue;
    mask[seed] = 0;
    component[0] = seed;
    let size = 1;
    let left = width;
    let right = 0;
    let top = height;
    let bottom = 0;
    for (let read = 0; read < size; read += 1) {
      const point = component[read];
      const x = point % width;
      const y = Math.floor(point / width);
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny += 1) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx += 1) {
          const index = ny * width + nx;
          if (!mask[index]) continue;
          mask[index] = 0;
          component[size] = index;
          size += 1;
        }
      }
    }
    visit({ left, top, right, bottom }, component, size);
  }
}
