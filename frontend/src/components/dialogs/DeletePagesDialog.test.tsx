import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { animatePageDeletion } from '@/components/sidebar/thumbnails/animatePageDeletion';
import { commandBus } from '@/core/commands/bus';
import { requestPageDeletion } from '@/core/events/pageDeletionRequest';
import { useSessionStore } from '@/core/session/store';
import { useToastStore } from '@/core/toast/store';
import { DeletePagesDialog } from './DeletePagesDialog';

vi.mock('@/components/sidebar/thumbnails/animatePageDeletion', () => ({ animatePageDeletion: vi.fn() }));
vi.mock('@/core/commands/bus', () => ({ commandBus: { execute: vi.fn() } }));

afterEach(() => {
  useSessionStore.getState().clearDocument();
  useToastStore.setState({ toasts: [] });
  vi.clearAllMocks();
});

it('does not apply the confirmed deletion if the same PDF is reopened during the animation', async () => {
  const pdf = { documentKey: 'sha256:three-pages', pageCount: 3, bytes: new Uint8Array([1, 2, 3]) };
  useSessionStore.getState().openDocument({ ...pdf, fileName: 'first.pdf' });

  let finishAnimation!: () => void;
  const finished = new Promise<void>((resolve) => { finishAnimation = resolve; });
  const cancel = vi.fn();
  vi.mocked(animatePageDeletion).mockReturnValue([{ finished, cancel } as unknown as Animation]);
  render(<DeletePagesDialog />);

  act(() => requestPageDeletion([1], 'toolbar'));
  fireEvent.click(screen.getByRole('button', { name: 'Delete page', exact: true }));
  expect(animatePageDeletion).toHaveBeenCalledWith([1]);

  await act(async () => {
    useSessionStore.getState().openDocument({ ...pdf, fileName: 'reopened.pdf' });
    finishAnimation();
  });

  expect(commandBus.execute).not.toHaveBeenCalled();
  expect(useSessionStore.getState().pageCount).toBe(3);
  expect(useToastStore.getState().toasts).toContainEqual(expect.objectContaining({ title: 'Delete Cancelled' }));
  expect(cancel).toHaveBeenCalledOnce();
});
