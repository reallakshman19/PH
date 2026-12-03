import { expect, it } from 'vitest';
import { fitCadSelection, selectionBounds } from './cadSelectionNavigation';

it('fits the translated stroke, clipped to the ported region, not its original location', () => {
  const region = { x: 20, y: 40, width: 100, height: 80 };
  const bounds = { x: 10, y: 47, width: 40, height: 0 };
  const translated = selectionBounds(bounds, region, { x: 90, y: 30 }, 4);
  expect(translated).toEqual({ x: 98, y: 75, width: 22, height: 4 });
  expect(selectionBounds(bounds, region, { x: 0, y: 0 }, 4)).toEqual({ x: 20, y: 45, width: 32, height: 4 });
  expect(selectionBounds(bounds, region, { x: 500, y: 30 }, 4)).toBeNull();
  expect(fitCadSelection(translated!, region, { width: 224, height: 148 }, 1)).toEqual({
    zoom: 8, anchor: { x: 89, y: 37 }, focus: { x: 112, y: 74 },
  });
});

it('handles a point or zero-height line without infinite zoom, and needs a measured viewport', () => {
  const page = { x: 0, y: 0, width: 500, height: 400 };
  expect(fitCadSelection({ x: 125, y: 160, width: 210, height: 0 }, page, { width: 468, height: 400 }, 0.936)?.zoom)
    .toBeCloseTo(420 / (210 * 0.936));
  expect(fitCadSelection({ x: 50, y: 50, width: 0, height: 0 }, page, { width: 468, height: 400 }, 0.936)?.zoom).toBe(8);
  expect(fitCadSelection(page, page, { width: 0, height: 0 }, 0.01)).toBeNull();
});
