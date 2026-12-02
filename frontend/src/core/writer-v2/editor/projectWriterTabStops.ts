import { readWriterTabStopDeclaration } from './writerParagraphTypography';
import { resolveWriterTab, writerDecimalAnchor, WRITER_TAB_STOPS_PROPERTY } from './writerTabStops';

const blockSelector = ':is(p, h1, h2, h3, h4, h5, h6)';
const projected = 'data-writer-tab-projected';
const tabClass = 'writer-v2-editor-tab';

function textWidth(text: Text, length = text.length): number {
  if (!length) return 0;
  const range = text.ownerDocument.createRange();
  range.setStart(text, 0);
  range.setEnd(text, length);
  return [...range.getClientRects()].reduce((sum, rect) => sum + rect.width, 0);
}

/** Visual projection only: real tab characters and cursor points stay in Lexical. */
export function projectWriterTabStops(root: HTMLElement): void {
  for (const block of root.querySelectorAll<HTMLElement>(`${blockSelector}:is([style*="${WRITER_TAB_STOPS_PROPERTY}"], [${projected}])`)) {
    const stops = readWriterTabStopDeclaration(block.style.getPropertyValue(WRITER_TAB_STOPS_PROPERTY));
    const tabs = [...block.querySelectorAll<HTMLElement>(`.${tabClass}`)];
    if (!stops) {
      block.removeAttribute(projected);
      for (const tab of tabs) {
        tab.style.removeProperty('width');
        tab.removeAttribute('data-writer-tab-leader');
      }
      if (block.hasAttribute('data-writer-tab-bars')) {
        block.removeAttribute('data-writer-tab-bars');
        block.style.removeProperty('background-image');
      }
      continue;
    }

    if (!block.hasAttribute(projected)) block.setAttribute(projected, '');
    const computed = getComputedStyle(block);
    const bounds = block.getBoundingClientRect();
    const scale = bounds.width / (parseFloat(computed.width) || bounds.width) || 1;
    const leftInset = (parseFloat(computed.marginLeft) || 0) + (parseFloat(computed.paddingLeft) || 0);
    const origin = bounds.left - (parseFloat(computed.marginLeft) || 0) * scale;
    const rightEdge = (bounds.right - origin) / scale;
    const bars = stops
      .filter(s => s.alignment === 'bar' && s.position >= leftInset && s.position <= rightEdge)
      .map(s => `linear-gradient(to right, transparent ${s.position - leftInset}px, currentColor ${s.position - leftInset}px ${s.position - leftInset + .6}px, transparent ${s.position - leftInset + .6}px)`);
    const background = bars.join(', ');
    if (background && block.getAttribute('data-writer-tab-bars') !== background) {
      block.setAttribute('data-writer-tab-bars', background);
      block.style.backgroundImage = background;
    } else if (!background && block.hasAttribute('data-writer-tab-bars')) {
      block.removeAttribute('data-writer-tab-bars');
      block.style.removeProperty('background-image');
    }
    if (!tabs.length) continue;

    const following = new Map<HTMLElement, Text[]>();
    const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let current: HTMLElement | null = null;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node instanceof HTMLElement && node.classList.contains(tabClass)) {
        current = node;
        following.set(node, []);
      } else if (node instanceof HTMLBRElement) current = null;
      else if (node instanceof Text && current && !current.contains(node)) following.get(current)?.push(node);
    }
    for (const tab of tabs) {
      const runs = following.get(tab) ?? [];
      const field = runs.map(t => t.data).join('');
      let offset = writerDecimalAnchor(field);
      let width = 0;
      let decimal = 0;
      for (const run of runs) {
        const full = textWidth(run);
        width += full;
        decimal += offset >= run.length ? full : textWidth(run, Math.max(0, offset));
        offset -= run.length;
      }
      const cursor = (tab.getBoundingClientRect().left - origin) / scale;
      const placement = resolveWriterTab(stops, cursor, rightEdge, { width: width / scale, decimal: decimal / scale });
      tab.style.width = `${Math.round(placement.advance * 100) / 100}px`;
      if (placement.leader === 'none') tab.removeAttribute('data-writer-tab-leader');
      else tab.setAttribute('data-writer-tab-leader', placement.leader);
    }
  }
}

export function observeWriterTabStops(root: HTMLElement): () => void {
  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      projectWriterTabStops(root);
    });
  };
  const mutations = new MutationObserver(records => {
    if (records.some(record => record.type !== 'attributes'
      || !(record.target instanceof HTMLElement)
      || !record.target.classList.contains(tabClass))) schedule();
  });
  mutations.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style', 'dir'] });
  const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : undefined;
  resize?.observe(root);
  const fonts = root.ownerDocument.fonts;
  fonts?.addEventListener('loadingdone', schedule);
  schedule();
  return () => {
    mutations.disconnect();
    resize?.disconnect();
    fonts?.removeEventListener('loadingdone', schedule);
    cancelAnimationFrame(frame);
  };
}
