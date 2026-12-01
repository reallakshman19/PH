import { FileAdapter } from '@/adapters/file/FileAdapter';
import type { Toast } from '@/core/toast/store';

export async function deliverExtractedPdf(
  bytes: Uint8Array,
  fileName: string,
  addToast: (toast: Omit<Toast, 'id'>) => void,
): Promise<void> {
  try {
    const delivery = await FileAdapter.deliverPdfCopy(bytes, fileName);
    if (delivery === 'saved') {
      addToast({ type: 'success', title: 'Pages Extracted', message: `Saved ${fileName}.` });
    } else if (delivery === 'cancelled') {
      addToast({ type: 'info', title: 'Extraction Cancelled', message: 'No download started.' });
    } else {
      addToast({
        type: 'info',
        title: 'Download Started',
        message: `Download started for ${fileName}; browser file receipt cannot be verified.`,
      });
    }
  } catch (err) {
    addToast({ type: 'error', title: 'Extraction Failed', message: err instanceof Error ? err.message : String(err) });
  }
}
