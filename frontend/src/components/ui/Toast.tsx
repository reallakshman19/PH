import React from 'react';
import { useToastStore } from '@/core/toast/store';
import type { Toast as ToastType } from '@/core/toast/store';
import { X, CheckCircle, AlertCircle, Info, Loader2 } from 'lucide-react';
import { createPortal } from 'react-dom';

const ToastIcon = ({ type }: { type: ToastType['type'] }) => {
  switch (type) {
    case 'success':
      return <CheckCircle className="w-5 h-5 text-green-500" />;
    case 'error':
      return <AlertCircle className="w-5 h-5 text-red-500" />;
    case 'info':
      return <Info className="w-5 h-5 text-blue-500" />;
    case 'progress':
      return <Loader2 className="w-5 h-5 text-blue-500 animate-spin" />;
  }
};

const ToastItem = ({ toast }: { toast: ToastType }) => {
  const removeToast = useToastStore((state) => state.removeToast);

  return (
    <div
      className={`flex w-full shrink-0 rounded-lg bg-white dark:bg-slate-800 shadow-lg ring-1 ring-black ring-opacity-5 overflow-hidden transform transition-all duration-300 ${
        toast.type === 'error' ? 'border-l-4 border-red-500' :
        toast.type === 'success' ? 'border-l-4 border-green-500' :
        toast.type === 'progress' ? 'border-l-4 border-blue-500' : ''
      }`}
      role="alert"
    >
      <div className="p-4 w-full">
        <div className="flex items-start">
          <div className="flex-shrink-0">
            <ToastIcon type={toast.type} />
          </div>
          <div className="ml-3 w-0 flex-1 pt-0.5">
            <p className="break-words text-sm font-medium text-slate-900 dark:text-slate-100">
              {toast.title}
            </p>
            {toast.message && (
              <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700 dark:text-slate-300">
                {toast.message}
              </p>
            )}
            {toast.type === 'progress' && toast.progress !== undefined && (
              <div className="mt-2 w-full bg-slate-200 dark:bg-slate-700 rounded-full h-1.5">
                <div
                  className="bg-blue-500 h-1.5 rounded-full transition-all duration-300"
                  style={{ width: `${Math.max(0, Math.min(100, toast.progress))}%` }}
                />
              </div>
            )}
          </div>
          <div className="ml-4 flex-shrink-0 flex">
            <button
              className="bg-white dark:bg-slate-800 rounded-md inline-flex text-slate-400 hover:text-slate-500 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
              type="button"
              onClick={() => removeToast(toast.id)}
            >
              <span className="sr-only">Dismiss notification</span>
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/** Workspace notifications occupy their own bounded row, rather than covering PDF controls. */
export const ToastProvider: React.FC<{ docked?: boolean }> = ({ docked = false }) => {
  const toasts = useToastStore((state) => state.toasts);
  if (!toasts.length) return null;

  const notifications = (
    <section aria-label="Notifications" tabIndex={0}
      className="flex max-h-[min(28dvh,12rem)] flex-col gap-2 overflow-x-hidden overflow-y-auto overscroll-contain border-t border-slate-200 bg-white px-2 py-1.5 dark:border-slate-700 dark:bg-slate-950 sm:px-4">
      {toasts.map((toast) => <ToastItem key={toast.id} toast={toast} />)}
    </section>
  );
  if (docked) return notifications;

  return createPortal(
    <div className="fixed inset-x-2 bottom-4 z-[100] ml-auto max-w-md sm:inset-x-4">
      {notifications}
    </div>,
    document.body,
  );
};
