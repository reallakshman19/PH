import type { PDFDocumentProxy } from 'pdfjs-dist';
import { describe, expect, it, vi } from 'vitest';
import { displayOptionalContent } from './displayOptionalContent';

const mocked = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('@/core/logger/service', () => mocked);

class FakeConfig {
  #off = 'known';
  getOrder() { return [this.#off]; }
  getGroup(id: string) { return id === this.#off ? { visible: false } : null; }
  get hasInitialVisibility() { return Boolean(this.#off); }
  isVisible = vi.fn((group) => group.type === 'OCG' ? group.id !== this.#off : false);
}

describe('display fallback for undeclared optional content', () => {
  it('reports a dangling direct group once, keeping its PDF.js visibility default and forwarding valid memberships', async () => {
    const original = new FakeConfig();
    const doc = { getOptionalContentConfig: vi.fn(async () => original) } as unknown as PDFDocumentProxy;
    const config = await displayOptionalContent(doc);
    const missing = { type: 'OCG', id: '2587R' };
    const known = { type: 'OCG', id: 'known' };
    const membership = { type: 'OCMD', ids: ['known', '2587R'] };
    expect(config.hasInitialVisibility).toBe(true);
    expect(config.getGroup('known')).toEqual({ visible: false });
    expect(config.isVisible(missing)).toBe(true);
    expect((await displayOptionalContent(doc)).isVisible(missing)).toBe(true);
    expect(config.isVisible(known)).toBe(false);
    expect(config.isVisible(membership)).toBe(false);
    expect(original.isVisible.mock.calls).toEqual([[known], [membership]]);
    expect(mocked.warn).toHaveBeenCalledTimes(1);
    expect(doc.getOptionalContentConfig).toHaveBeenCalledWith({ intent: 'display' });
  });
});
