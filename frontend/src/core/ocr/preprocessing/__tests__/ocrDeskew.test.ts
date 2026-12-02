import { describe, expect, it } from 'vitest';
import type { OcrAffineTransform } from '../../types';
import { estimateOcrDeskewAngle, getOcrDeskewGeometry } from '../ocrDeskew';

function renderLines(width: number, height: number, degrees: number): Uint8Array {
  const buffer = new Uint8Array(width * height).fill(255);
  const slope = Math.tan(degrees * Math.PI / 180);
  for (let line = 40; line < height - 30; line += 22) {
    for (let anchor = 45; anchor < width - 45; anchor += 11) {
      for (let x = anchor; x < anchor + 5; x += 1) {
        const top = line + Math.round(slope * (x - width / 2));
        for (let y = top; y < top + 7; y += 1) {
          buffer[y * width + x] = 20;
        }
      }
    }
  }
  return buffer;
}

function mapPoint(transform: OcrAffineTransform, x: number, y: number): [number, number] {
  const [a, b, c, d, e, f] = transform;
  return [a * x + c * y + e, b * x + d * y + f];
}

describe('OCR deskew', () => {
  it('corrects rows tilted in either direction and leaves straight or blank rasters alone', () => {
    const width = 400;
    const height = 240;
    expect(estimateOcrDeskewAngle(renderLines(width, height, 6), width, height))
      .toBeGreaterThan(4.5);
    expect(estimateOcrDeskewAngle(renderLines(width, height, -7), width, height))
      .toBeLessThan(-5.5);
    expect(estimateOcrDeskewAngle(renderLines(width, height, 0), width, height)).toBe(0);
    expect(estimateOcrDeskewAngle(new Uint8Array(width * height).fill(255), width, height)).toBe(0);
  });

  it('keeps the image within its pixel budget and maps the rotated raster back to the PDF', () => {
    const width = 980;
    const height = 1650;
    const original: OcrAffineTransform = [0, 0.5, 0.5, 0, 25, 140];
    for (const angle of [-8, 8]) {
      const transform = getOcrDeskewGeometry(width, height, angle, original);
      expect(transform.width * transform.height).toBeLessThanOrEqual(width * height);
      for (const [x, y] of [[0, 0], [width, 0], [0, height], [width, height], [234, 528]]) {
        const [rx, ry] = mapPoint(transform.imageTransform, x, y);
        expect(rx).toBeGreaterThanOrEqual(-1e-8);
        expect(ry).toBeGreaterThanOrEqual(-1e-8);
        expect(rx).toBeLessThanOrEqual(transform.width + 1e-8);
        expect(ry).toBeLessThanOrEqual(transform.height + 1e-8);
        const [expectedX, expectedY] = mapPoint(original, x, y);
        const [pdfX, pdfY] = mapPoint(transform.pixelToPdfTransform, rx, ry);
        expect(pdfX).toBeCloseTo(expectedX, 8);
        expect(pdfY).toBeCloseTo(expectedY, 8);
      }
    }
  });
});
