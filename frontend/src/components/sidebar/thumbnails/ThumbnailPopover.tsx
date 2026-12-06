import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export function ThumbnailPopover({ label, icon, children, closeOnAction = false, active = false }: {
  label: string;
  icon: ReactNode;
  children: ReactNode;
  closeOnAction?: boolean;
  active?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  return (
    <div ref={wrapper} onKeyDown={(event) => {
      if (event.key !== 'Escape' || !open) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }}>
      <button
        type="button"
        ref={trigger}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={label}
        className={'grid size-8 place-items-center rounded hover:bg-slate-100 focus-visible:outline focus-visible:outline-blue-500 dark:hover:bg-slate-800 ' + (active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-600 dark:text-slate-300')}
        onClick={() => setOpen(!open)}
      >{icon}</button>
      {open && (
        <div
          id={id}
          role="group"
          aria-label={label}
          className="absolute inset-x-1 top-full z-20 max-h-[min(55dvh,24rem)] overflow-auto rounded-md border border-slate-200 bg-white p-2 shadow-lg dark:border-slate-700 dark:bg-slate-900"
          onClick={(event) => {
            if (!(event.target instanceof Element)) return;
            const action = event.target.closest('button:not([disabled])');
            if (action && (closeOnAction || action.hasAttribute('data-dismiss-popover'))) {
              setOpen(false);
              trigger.current?.focus();
            }
          }}
        >{children}</div>
      )}
    </div>
  );
}
