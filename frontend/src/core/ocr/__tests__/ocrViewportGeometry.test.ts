import { describe, expect, it } from 'vitest';
import {
  extractScaleOneViewportTransform,
  projectRectWithAffineTransform,
  rotateViewportTransformClockwise,
} from '../ocrViewportGeometry';

describe('ocrViewportGeometry', () => {
  it('reads scale-1 transform directly when supplied on the viewport', () => {
    const transform = extractScaleOneViewportTransform({
      transform: [1, 0, 0, -1, -70, 720],
    });
    expect(transform).toEqual([1, 0, 0, -1, -70, 720]);
  });

  it('recovers scale-1 viewport transform by inverting convertToPdfPoint across rotations and displaced CropBox', () => {
    const mockViewport = (forward: (x: number, y: number) => [number, number]) => {
      // Invert affine forward map via 3-point query to supply exact convertToPdfPoint
      const inv = (px: number, py: number): [number, number] => {
        const [p0, p1, p2] = [forward(0, 0), forward(1, 0), forward(0, 1)];
        const ux = p1[0] - p0[0];
        const vx = p2[0] - p0[0];
        const uy = p1[1] - p0[1];
        const vy = p2[1] - p0[1];
        const det = ux * vy - vx * uy;
        const dx = px - p0[0];
        const dy = py - p0[1];
        return [
          (vy * dx - vx * dy) / det,
          (-uy * dx + ux * dy) / det,
        ];
      };
      return {
        convertToPdfPoint: inv,
      };
    };

    // 90 deg CW with CropBox [70, 100, 540, 720] => forward [0, 1, 1, 0, -100, -70]
    const vp90 = mockViewport((x, y) => [y - 100, x - 70]);
    const t90 = extractScaleOneViewportTransform(vp90);
    expect(t90).toEqual([0, 1, 1, 0, -100, -70]);

    // 270 deg CW with CropBox [70, 100, 540, 720] => forward [0, -1, -1, 0, 720, 540]
    const vp270 = mockViewport((x, y) => [720 - y, 540 - x]);
    const t270 = extractScaleOneViewportTransform(vp270);
    expect(t270).toEqual([0, -1, -1, 0, 720, 540]);
  });

  it('returns undefined instead of fabricating a transform when viewport has no transform or convertToPdfPoint', () => {
    expect(extractScaleOneViewportTransform({})).toBeUndefined();
  });

  it('projects all four corners of a rect and rotates scale-1 transform clockwise', () => {
    const t0 = [1, 0, 0, -1, -70, 720] as const;
    const projected0 = projectRectWithAffineTransform(
      { x: 100, y: 500, width: 80, height: 40 },
      t0,
    );
    expect(projected0).toEqual({
      x: 30,
      y: 180,
      width: 80,
      height: 40,
    });

    const t90 = rotateViewportTransformClockwise(t0, 470, 620, 90);
    expect(t90).toEqual([0, 1, 1, 0, -100, -70]);

    const t180 = rotateViewportTransformClockwise(t0, 470, 620, 180);
    expect(t180).toEqual([-1, 0, 0, 1, 540, -100]);

    const t270 = rotateViewportTransformClockwise(t0, 470, 620, 270);
    expect(t270).toEqual([0, -1, -1, 0, 720, 540]);
  });
});
