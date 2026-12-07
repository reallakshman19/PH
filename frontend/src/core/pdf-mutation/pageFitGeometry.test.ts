import { expect, it } from 'vitest';
import { planResizeFit } from './pageFitGeometry';

it('fits the visible area of a rotated crop, not the unrotated media sheet', () => {
  const fit = planResizeFit({
    pageIndex: 0, visible: { x: 20, y: 30, width: 220, height: 320 }, rotation: 90, userUnit: 1,
    target: { width: 200, height: 110 }, orientation: 'landscape', alignment: 'center',
  });
  expect(fit).toMatchObject({
    contentScale: 0.5, previous: { x: 20, y: 30, width: 220, height: 320 },
    next: { x: 10, y: -5, width: 110, height: 200 },
    shift: { x: 20, y: 0 }, displayWidth: 200, displayHeight: 110, clipsVisibleArea: false,
  });
});

it('uses physical target sizes without altering UserUnit', () => {
  const fit = planResizeFit({
    pageIndex: 4, visible: { x: -10, y: -30, width: 200, height: 150 }, rotation: 0, userUnit: 2,
    target: { width: 200, height: 150 }, orientation: 'preserve', alignment: 'center',
  });
  expect(fit.contentScale).toBe(0.5);
  expect(fit.userUnit).toBe(2);
  expect(fit.next).toEqual({ x: -5, y: -15, width: 100, height: 75 });
});
