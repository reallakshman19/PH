import { describe, expect, it } from 'vitest';
import { createPageFillRequests } from './pageFillRequests';
describe('page fill request lifecycle', () => {
  it('retains explicit intent across component remounts, with untouched pages idle', () => {
    const requests = createPageFillRequests();
    expect(requests.read(1, 'p2')).toBeUndefined();
    requests.set(1, 'p2', true);
    expect(requests.read(1, 'p2')).toEqual({ visible: true });
    expect(requests.read(1, 'p3')).toBeUndefined();
  });
  it('does not transfer old page intent to another open document', () => {
    const requests = createPageFillRequests();
    requests.set(1, 'p2', true);
    expect(requests.read(2, 'p2')).toBeUndefined();
  });
  it('preserves an explicit hide choice without loading untouched pages', () => {
    const requests = createPageFillRequests();
    requests.set(1, 'p2', true);
    requests.set(1, 'p2', false);
    expect(requests.read(1, 'p2')).toEqual({ visible: false });
    expect(requests.read(1, 'p1')).toBeUndefined();
  });
});
