import React from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis, PanelTop, PanelTopClose } from 'lucide-react';

type MenuState = {
  x: number;
  y: number;
  origin: HTMLElement;
  triggerId?: string;
  afterAction?: () => void;
};
type Presentation = {
  hidden: boolean;
  menu: MenuState | null;
  menuId: string;
  commandsId: string;
  open: (menu: MenuState) => void;
  close: (returnFocus?: boolean) => void;
  setToolbarHidden: (hidden: boolean) => void;
};
const Context = React.createContext<Presentation | null>(null);
const keyFor = (mobile: boolean) => `docplane:toolbar:${mobile ? 'mobile' : 'desktop'}`;
const blockedTarget = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), a[href], [role="dialog"], [role="menu"]';

function readPreference(mobile: boolean): boolean {
  try { return localStorage.getItem(keyFor(mobile)) === 'hidden'; }
  catch { return false; }
}

export function ToolbarPresentationProvider({ mobile, children }: React.PropsWithChildren<{ mobile: boolean }>) {
  const [preferences, setPreferences] = React.useState(() => ({
    desktop: readPreference(false),
    mobile: readPreference(true),
  }));
  const viewport = mobile ? 'mobile' : 'desktop';
  const hidden = preferences[viewport];
  const [entry, setEntry] = React.useState<(MenuState & { viewport: typeof viewport }) | null>(null);
  const menu = entry?.viewport === viewport ? entry : null;
  const menuId = React.useId();
  const commandsId = React.useId();
  const popup = React.useRef<HTMLDivElement>(null);
  const action = React.useRef<HTMLButtonElement>(null);
  const pendingFocus = React.useRef<'restore' | 'commands' | null>(null);
  const open = (next: MenuState) => setEntry({ ...next, viewport });
  const close = (returnFocus = false) => {
    setEntry(null);
    if (returnFocus && menu?.origin.isConnected) menu.origin.focus({ preventScroll: true });
  };
  const setToolbarHidden = (next: boolean) => {
    pendingFocus.current = next ? 'restore' : 'commands';
    setPreferences(previous => ({ ...previous, [viewport]: next }));
    try { localStorage.setItem(keyFor(mobile), next ? 'hidden' : 'shown'); } catch { /* In-memory preference still works. */ }
    setEntry(null);
    menu?.afterAction?.();
  };

  React.useLayoutEffect(() => {
    if (menu) action.current?.focus({ preventScroll: true });
  }, [menu]);
  React.useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    const commands = document.getElementById(commandsId);
    const firstCommand = Array.from(commands?.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex="0"]') ?? [])
      .find(element => element.getClientRects().length > 0);
    const element = target === 'restore'
      ? document.querySelector<HTMLElement>('[data-toolbar-restore]')
      : firstCommand ?? document.querySelector<HTMLElement>('[data-toolbar-fallback-focus]');
    element?.focus({ preventScroll: true });
  }, [hidden, commandsId]);

  React.useEffect(() => {
    if (!menu) return;
    const onPointer = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (!popup.current?.contains(event.target) && !menu.origin.contains(event.target)) setEntry(null);
    };
    const onResize = () => {
      setEntry(null);
      if (menu.origin.isConnected) menu.origin.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('resize', onResize);
    };
  }, [menu]);

  return (
    <Context.Provider value={{ hidden, menu, menuId, commandsId, open, close, setToolbarHidden }}>
      {children}
      {menu && createPortal(
        <div
          ref={popup}
          id={menuId}
          role="menu"
          aria-label="Toolbar options"
          className="pointer-events-auto fixed z-[100] w-44 max-w-[calc(100vw-16px)] rounded-lg border border-slate-200 bg-white p-1 text-slate-800 shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 184)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 62)),
          }}
          onContextMenu={event => event.preventDefault()}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              close(true);
            } else if (event.key === 'Tab') {
              close(true);
            } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
              event.preventDefault();
              action.current?.focus({ preventScroll: true });
            }
          }}
        >
          <button
            ref={action}
            type="button"
            role="menuitem"
            aria-controls={commandsId}
            onClick={() => setToolbarHidden(!hidden)}
            className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-slate-100 focus-visible:bg-blue-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 dark:hover:bg-slate-800 dark:focus-visible:bg-slate-800"
          >
            {hidden ? <PanelTop className="size-4" aria-hidden="true" /> : <PanelTopClose className="size-4" aria-hidden="true" />}
            {hidden ? 'Restore toolbar' : 'Hide toolbar'}
          </button>
        </div>,
        menu.origin.closest('[role="dialog"][aria-modal="true"]') ?? document.body,
      )}
    </Context.Provider>
  );
}

export function ToolbarMenuSurface({ children, toolbarOptions = true, ...props }: React.ComponentPropsWithoutRef<'div'> & { toolbarOptions?: boolean }) {
  const presentation = React.useContext(Context);
  return (
    <div {...props} tabIndex={-1}
      onContextMenu={event => {
        if (!toolbarOptions || !presentation || event.defaultPrevented || !(event.target instanceof Element) || !event.currentTarget.contains(event.target)
          || event.target.closest(blockedTarget)) return;
        event.preventDefault();
        const origin = event.target.closest<HTMLElement>('button, [tabindex="0"]') ?? event.currentTarget;
        presentation.open({ x: event.clientX, y: event.clientY, origin, triggerId: origin.id });
      }}
      onKeyDown={event => {
        if (!toolbarOptions || !presentation || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return;
        if (!(event.target instanceof HTMLElement) || !event.currentTarget.contains(event.target)
          || event.target.closest(blockedTarget)) return;
        event.preventDefault();
        event.stopPropagation();
        const bounds = event.target.getBoundingClientRect();
        presentation.open({ x: bounds.left, y: bounds.bottom, origin: event.target, triggerId: event.target.id });
      }}
    >{children}</div>
  );
}

export function ToolbarCommands(props: React.ComponentPropsWithoutRef<'div'>) {
  const presentation = React.useContext(Context);
  return <ToolbarMenuSurface {...props} id={presentation?.commandsId} hidden={presentation?.hidden} inert={presentation?.hidden} />;
}

export function ToolbarOptionsButton({ expandedLabel = false, afterAction }: {
  expandedLabel?: boolean; afterAction?: () => void;
}) {
  const presentation = React.useContext(Context);
  const triggerId = React.useId();
  if (!presentation) return null;
  const expanded = presentation.menu?.triggerId === triggerId;
  return (
    <button
      id={triggerId}
      type="button"
      aria-label="Toolbar options"
      title="Toolbar options"
      aria-haspopup="menu"
      aria-expanded={expanded}
      aria-controls={expanded ? presentation.menuId : undefined}
      onClick={event => {
        if (expanded) { presentation.close(true); return; }
        const bounds = event.currentTarget.getBoundingClientRect();
        presentation.open({
          x: expandedLabel ? bounds.left : bounds.right - 176,
          y: expandedLabel ? bounds.top - 54 : bounds.bottom,
          origin: event.currentTarget,
          triggerId,
          afterAction,
        });
      }}
      className={expandedLabel
        ? 'flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-3 text-xs font-medium dark:border-slate-700'
        : 'grid size-7 shrink-0 place-items-center rounded-md text-slate-600 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 dark:text-slate-300 dark:hover:bg-slate-800'}
    >
      <Ellipsis className="size-4" aria-hidden="true" />
      {expandedLabel && 'Toolbar options'}
    </button>
  );
}

export function FloatingToolbarRestore() {
  const presentation = React.useContext(Context);
  if (!presentation?.hidden) return null;
  return (
    <button
      type="button"
      data-toolbar-restore
      aria-label="Restore toolbar"
      title="Restore toolbar"
      aria-controls={presentation.commandsId}
      onClick={() => presentation.setToolbarHidden(false)}
      className="absolute bottom-8 right-4 z-30 grid size-11 place-items-center rounded-full border border-blue-300 bg-white text-blue-700 shadow-lg hover:bg-blue-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-blue-700 dark:bg-slate-900 dark:text-blue-300 dark:hover:bg-slate-800"
    >
      <PanelTop className="size-5" aria-hidden="true" />
    </button>
  );
}
