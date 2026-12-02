import { expect, it } from 'vitest';
import { divideTableCrop, trimBlankSectionMargin } from './ocrTableDivider';

it('keeps two sections in the exact original crop coordinate frame', () => {
  const gray = new Uint8Array(400 * 300).fill(255);
  expect(divideTableCrop(gray, 400, 300, { axis: 'y', fraction: .6 })).toEqual([
    {x:0,y:0,width:400,height:180}, {x:0,y:180,width:400,height:120},
  ]);
  expect(divideTableCrop(gray, 400, 300, { axis: 'x', fraction: .5 })?.[1]).toEqual({x:200,y:0,width:200,height:300});
});

it('rejects cuts near the edge, malformed inputs, and scans whose gutter crosses dark ink', () => {
  const gray = new Uint8Array(400 * 300).fill(255);
  expect(divideTableCrop(gray, 400, 300, { axis: 'y', fraction: .1 })).toBeUndefined();
  expect(divideTableCrop(gray, 400, 300, { axis: 'y', fraction: NaN })).toBeUndefined();
  gray.fill(12, 150 * 400 + 80, 150 * 400 + 95);
  expect(divideTableCrop(gray, 400, 300, { axis: 'y', fraction: .5 })).toBeUndefined();
  expect(divideTableCrop(gray, 400, 300, { axis: 'x', fraction: .5 })).toBeDefined();
});

it('trims only blank margins without shifting outside the approved section', () => {
  const gray = new Uint8Array(400 * 300).fill(255);
  for (let y = 190; y < 255; y++) gray.fill(10, y * 400 + 95, y * 400 + 300);
  const section = { x: 45, y: 150, width: 320, height: 150 };
  expect(trimBlankSectionMargin(gray, 400, section)).toEqual({ x:88, y:185, width:219, height:75 });
});
