import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { downloadBlob } from '@/core/document/download';
import { TableCsvActions } from './TableCsvActions';

vi.mock('@/core/document/download', () => ({ downloadBlob: vi.fn() }));
const original = [['Length','Pressure'], ['mm','MPa'], ['001.25','0.75']];
const button = (name: string) => screen.getByRole('button', { name });

async function csvAt(index: number) {
  const blob = vi.mocked(downloadBlob).mock.calls[index][0];
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsText(blob);
  });
}

beforeEach(() => vi.clearAllMocks());

it('keeps exact download as the default before and after a header preview', async () => {
  render(<TableCsvActions name="crop" getSnapshot={() => ({ rows: original })} />);
  fireEvent.click(button('Preview header cleanup'));
  expect(screen.getByText('Suggested CSV header: Length (mm) · Pressure (MPa)')).toBeTruthy();
  expect(downloadBlob).not.toHaveBeenCalled();
  fireEvent.click(button('Download CSV'));
  fireEvent.click(button('Download CSV with suggested header'));
  expect(await csvAt(0)).toBe('"Length","Pressure"\r\n"mm","MPa"\r\n"001.25","0.75"\r\n');
  expect(await csvAt(1)).toBe('"Length (mm)","Pressure (MPa)"\r\n"001.25","0.75"\r\n');
  expect(original[1]).toEqual(['mm','MPa']);
});

it('does not download a stale folded preview after the selected table changes', async () => {
  let rows = original;
  render(<TableCsvActions name="crop" getSnapshot={async () => ({ rows })} />);
  fireEvent.click(button('Preview header cleanup'));
  const apply = await screen.findByRole('button', { name: 'Download CSV with suggested header' });
  rows = [original[0], original[1], ['002.5', '0.75']];
  fireEvent.click(apply);
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('The table changed'));
  expect(downloadBlob).not.toHaveBeenCalled();
});
