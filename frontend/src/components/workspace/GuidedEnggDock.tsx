import { useId, useRef, type ReactNode } from 'react';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';

/** The PDF stays mounted and visible. Collapse changes presentation, not the tool session. */
export function GuidedEnggDock({ title, collapsed, onToggle, children }: {
  title: string;
  collapsed: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const bodyId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const Icon = collapsed ? PanelRightOpen : PanelRightClose;
  return (
    <aside aria-label="Engineering tool panel"
      className={collapsed
        ? 'absolute right-2 top-2 z-[120] rounded border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-950'
        : 'absolute inset-y-0 right-0 z-[120] flex w-[calc(100%-2.75rem)] max-w-xl min-h-0 min-w-0 flex-col border-l bg-white shadow-lg dark:border-slate-700 dark:bg-slate-950 lg:static lg:z-auto lg:w-[44%] lg:max-w-none lg:shrink-0 lg:shadow-none'}>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-2 dark:border-slate-700">
        {!collapsed && <span className="min-w-0 text-xs font-semibold">{title}</span>}
        <button type="button" ref={toggle} aria-controls={bodyId} aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand engineering panel' : 'Collapse engineering panel'}
          title={collapsed ? 'Expand engineering panel' : 'Collapse engineering panel'}
          className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded hover:bg-slate-100 focus-visible:outline-2 dark:hover:bg-slate-800"
          onClick={() => { onToggle(); toggle.current?.focus(); }}>
          <Icon size={18} aria-hidden="true" />
        </button>
      </div>
      <div id={bodyId} hidden={collapsed} inert={collapsed}
        className={collapsed ? 'hidden' : '@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'}>
        {children}
      </div>
    </aside>
  );
}
