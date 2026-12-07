import type { Toast } from '@/core/toast/store';

export async function cleanupNativeAssets(addToast: (toast: Omit<Toast, 'id'>) => void) {
  try {
    const { cleanUnusedNativeClipboardResources } = await import('@/core/pdf-annotations/nativeClipboardGc');
    const result = await cleanUnusedNativeClipboardResources();
    addToast({
      type: 'info',
      title: 'Native resource cleanup',
      message: `${result.removed.length} unused resource(s) removed; ${result.reclaimedBytes} bytes reclaimed. ${result.warnings.join(' ')}`.trim(),
      duration: 10000,
    });
  } catch (cause) {
    addToast({ type: 'info', title: 'Native resources retained', message: String(cause) });
  }
}
