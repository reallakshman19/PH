import { describe, expect, it } from 'vitest';
import { estimatePhotoMesh, mapPhotoRectToSource, photoSourceY, planPhotoRegions, type PhotoMesh } from '../ocrPhotoLayout';

const width = 520, height = 800;

function foreground() {
  const gray = new Uint8Array(width * height).fill(255);
  const rect = (left: number, top: number, w: number, h: number) => {
    for (let y = top; y < top + h; y++) gray.fill(20, y * width + left, y * width + left + w);
  };
  return { gray, rect };
}

describe('photographed-page geometry', () => {
  it('uses a repeatable local bend but leaves the page edges and x anchors unchanged', () => {
    const { gray, rect } = foreground();
    for (let y = 145; y < 660; y += 25) {
      for (let x = 24; x < 495; x += 12) {
        rect(x, y + Math.round((x - 260) ** 2 / 1350), 5, 5);
      }
    }
    const mesh = estimatePhotoMesh(gray, width, height);
    expect(mesh).not.toBeNull();
    expect(photoSourceY(mesh!, 70, 400)).toBeGreaterThan(photoSourceY(mesh!, 260, 400) + 10);
    expect(photoSourceY(mesh!, 70, 0)).toBe(0);
    expect(photoSourceY(mesh!, 70, height)).toBe(height);
    for (let x = 0; x <= width; x += 5) {
      for (let y = 0; y < height; y += 10) {
        expect(photoSourceY(mesh!, x, y + 10)).toBeGreaterThan(photoSourceY(mesh!, x, y));
      }
    }
  });

  it('maps a word against interior mesh knots as well as corners', () => {
    const mesh: PhotoMesh = { width: 100, height: 100, x: [0, 50, 100], y: [0, 50, 100],
      offsets: [0, 0, 0, 0, 20, 0, 0, 0, 0] };
    const rect = mapPhotoRectToSource({ left: 80, top: 80, width: 40, height: 20 }, mesh, 200, 200);
    expect(rect).toEqual({ left: 80, top: 80 + 25.6, width: 40, height: 100 + 40 - (80 + 25.6) });
  });

  it('leaves flat or unobservable pages unwarped', () => {
    const { gray, rect } = foreground();
    expect(estimatePhotoMesh(gray, width, height)).toBeNull();
    for (let y = 140; y < 650; y += 24) for (let x = 30; x < 475; x += 10) rect(x, y, 4, 5);
    expect(estimatePhotoMesh(gray, width, height)).toBeNull();
  });
});

describe('photographed-page regions', () => {
  it('partitions independently ruled columns without dropping outside content', () => {
    const { gray, rect } = foreground();
    for (const x of [40, 185, 325, 475]) rect(x, 160, 2, 460);
    for (const y of [160, 260, 370, 510, 618]) rect(40, y, 437, 2);
    const regions = planPhotoRegions(gray, width, height);
    expect(regions.filter(region => region.group === 1)).toHaveLength(5);
    expect(regions.at(0)).toMatchObject({ mode: '3', top: 0, height: 160 });
    expect(regions.at(-1)).toMatchObject({ mode: '3', top: 620, height: 180 });
    expect(regions.reduce((sum, region) => sum + region.width * region.height, 0)).toBe(width * height);
  });

  it('splits a true gutter but refuses it when a full-width line crosses', () => {
    const { gray, rect } = foreground();
    for (let y = 145; y < 650; y += 18) {
      for (let x = 60; x < 219; x += 10) rect(x, y, 6, 5);
      for (let x = 302; x < 470; x += 10) rect(x, y, 6, 5);
    }
    expect(planPhotoRegions(gray, width, height)).toHaveLength(2);
    rect(120, 55, 270, 3);
    expect(planPhotoRegions(gray, width, height)).toHaveLength(1);
  });
});
