export function animatePageDeletion(pageIndices: number[]): Animation[] {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return [];

  return pageIndices.flatMap((index) => {
    const card = document.getElementById(`thumbnail-${index + 1}`);
    const list = card?.closest('[data-thumbnail-list]');
    if (!card?.animate || !list?.getClientRects().length) return [];

    const cardBounds = card.getBoundingClientRect();
    const listBounds = list.getBoundingClientRect();
    if (cardBounds.bottom <= listBounds.top || cardBounds.top >= listBounds.bottom) return [];

    return [card.animate([
      { opacity: 1, transform: 'scale(1)' },
      { opacity: 0, transform: 'translateX(-8px) scale(0.94)' },
    ], { duration: 180, easing: 'ease-in', fill: 'forwards' })];
  });
}
