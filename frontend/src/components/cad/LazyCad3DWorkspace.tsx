import { lazy } from 'react';
import { error as logError } from '@/core/logger/service';

function CadModuleUnavailable() {
  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">3D Canvas couldn’t load</p>
      <p className="max-w-md text-sm text-slate-600 dark:text-slate-300">
        The app may have been updated, or a required file couldn’t be downloaded.
        Return to 2D to keep working. Save or download your changes before refreshing this tab.
      </p>
    </div>
  );
}

export const Cad3DWorkspace = lazy(async () => {
  try {
    return await import('./Cad3DWorkspace');
  } catch (error) {
    // React caches a rejected lazy import. Retrying the same component
    // does not fetch a deleted release URL, and auto-reloading loses work.
    logError('system', 'Could not load the 3D Canvas module', { error: String(error) });
    return { default: CadModuleUnavailable };
  }
});
